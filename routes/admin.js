const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { q, one, run, getConfig, setConfig } = require('../src/db');
const u = require('../src/util');
const regras = require('../src/regras');
const mp = require('../src/mercadopago');
const router = express.Router();

const precisaAdmin = (req, res, next) => {
  if (req.session.adminId) return next();
  if (req.query.entrou) {
    // O login deu certo, mas o navegador não devolveu o cookie da sessão.
    const cookie = req.headers.cookie || '';
    console.log(`[sessao] login ok mas sem sessão na volta — cookie ${cookie.includes('connect.sid') ? 'enviado (sessão não encontrada)' : 'NÃO enviado pelo navegador'} — ${req.headers['user-agent'] || ''}`);
    return render(res.status(401), 'entrar', { titulo: 'Painel da Cactus', erro: 'Senha correta, mas o seu navegador bloqueou o cookie de login. Libere os cookies para este site (ícone à esquerda do endereço) ou desative extensões de bloqueio e tente de novo.' });
  }
  res.redirect('/admin/entrar');
};
const precisaMaster = (req, res, next) => {
  if (res.locals.admin && res.locals.admin.papel === 'master') return next();
  req.flash('erro', 'Só o usuário master pode gerenciar os acessos.');
  res.redirect('/admin/configuracoes');
};
const render = (res, view, dados) => res.render('admin/' + view, { painel: true, ...dados });

async function salvarImagem(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  if (m[2].length > 3e6) throw new Error('Imagem muito grande');
  return (await run('INSERT INTO midias (mime, dados) VALUES (?, ?)', [m[1], m[2]])).lastId;
}
const siteUrl = (req) => (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
async function listaDesafios(soDesafios) {
  const rows = await q("SELECT id, titulo, slug, categoria FROM desafios ORDER BY categoria, data_inicio DESC");
  rows.forEach((r) => { if (u.ehTreino(r)) r.titulo = `Treino: ${r.titulo}`; });
  return soDesafios ? rows.filter((r) => !u.ehTreino(r)) : rows;
}

// ---------- Login ----------
router.get('/entrar', (req, res) => (req.session.adminId ? res.redirect('/admin') : render(res, 'entrar', { titulo: 'Painel da Cactus', erro: null })));
router.post('/entrar', async (req, res, next) => {
  try {
    const a = await one('SELECT * FROM admins WHERE email = ?', [String(req.body.email || '').trim().toLowerCase()]);
    const senha = String(req.body.senha || '');
    let ok = !!a && (await bcrypt.compare(senha, a.senha_hash) || await bcrypt.compare(senha.trim(), a.senha_hash));
    // Recuperação do master: a senha definida em ADMIN_SENHA no Render sempre funciona para ele.
    const envSenha = String(process.env.ADMIN_SENHA || '').trim();
    if (!ok && a && a.papel === 'master' && envSenha && senha.trim() === envSenha) {
      ok = true;
      await run('UPDATE admins SET senha_hash = ? WHERE id = ?', [await bcrypt.hash(envSenha, 10), a.id]);
    }
    if (!ok) console.log(`[login] falhou para ${String(req.body.email || '').trim().toLowerCase()} (${a ? 'senha não confere' : 'e-mail não cadastrado'})`);
    if (!ok) return render(res.status(401), 'entrar', { titulo: 'Painel da Cactus', erro: 'E-mail ou senha incorretos.' });
    req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.adminId = a.id;
      console.log(`[login] ok para ${a.email}`);
      res.redirect('/admin?entrou=1');
    });
  } catch (e) { next(e); }
});
router.get('/sair', (req, res) => { delete req.session.adminId; res.redirect('/admin/entrar'); });

router.use(precisaAdmin);
router.use(async (req, res, next) => {
  try {
    res.locals.contadores = {
      validar: 0,
      enviar: Number((await one("SELECT COUNT(*) AS n FROM inscricoes WHERE status = 'pago' AND entrega_status IN ('concluiu','separando')")).n),
    };
    res.locals.mpDemo = await mp.modoDemo();
    next();
  } catch (e) { next(e); }
});

// ---------- Visão geral ----------
router.get('/', async (req, res, next) => {
  try {
    const desafios = await q(`SELECT d.*,
        (SELECT COUNT(*) FROM inscricoes i WHERE i.desafio_id = d.id AND i.status = 'pago') AS pagos,
        (SELECT COUNT(*) FROM inscricoes i WHERE i.desafio_id = d.id AND i.status = 'pendente') AS pendentes,
        (SELECT COALESCE(SUM(valor_base), 0) FROM inscricoes i WHERE i.desafio_id = d.id AND i.status = 'pago') AS arrecadado,
        (SELECT COUNT(*) FROM inscricoes i WHERE i.desafio_id = d.id AND i.status = 'pago' AND i.entrega_status != 'correndo') AS concluidos,
        (SELECT COUNT(*) FROM atividades a JOIN inscricoes i ON i.id = a.inscricao_id WHERE i.desafio_id = d.id AND a.origem = 'manual' AND a.criado_em >= datetime('now', '-1 day')) AS validar,
        (SELECT COUNT(*) FROM inscricoes i WHERE i.desafio_id = d.id AND i.status = 'pago' AND i.entrega_status IN ('concluiu','separando')) AS enviar
      FROM desafios d ORDER BY d.data_inicio DESC`);
    desafios.forEach((d) => { d.fase = u.fase(d); });
    const tot = desafios.reduce((t, d) => ({ pagos: t.pagos + Number(d.pagos), arrecadado: t.arrecadado + Number(d.arrecadado), validar: t.validar + Number(d.validar), enviar: t.enviar + Number(d.enviar) }), { pagos: 0, arrecadado: 0, validar: 0, enviar: 0 });
    render(res, 'inicio', { titulo: 'Visão geral', desafios, tot, mpConta: await mp.conta() });
  } catch (e) { next(e); }
});

// ---------- Desafios ----------
router.get('/desafios', async (req, res, next) => {
  try {
    const desafios = await q(`SELECT d.*, (SELECT COUNT(*) FROM inscricoes i WHERE i.desafio_id = d.id AND i.status = 'pago') AS pagos FROM desafios d ORDER BY d.data_inicio DESC`);
    desafios.forEach((d) => { d.fase = u.fase(d); });
    render(res, 'desafios', { titulo: 'Desafios', desafios });
  } catch (e) { next(e); }
});
router.get('/desafios/novo', (req, res) => { const treino = req.query.categoria === 'treino'; render(res, 'desafio-form', { titulo: treino ? 'Novo treino presencial' : 'Novo desafio', d: { publicado: 0, categoria: treino ? 'treino' : 'desafio' }, erro: null }); });
router.get('/desafios/:id/editar', async (req, res, next) => {
  try {
    const d = await one('SELECT * FROM desafios WHERE id = ?', [Number(req.params.id)]);
    if (!d) return res.redirect('/admin/desafios');
    render(res, 'desafio-form', { titulo: `Editar — ${d.titulo}`, d, erro: null });
  } catch (e) { next(e); }
});
router.post(['/desafios/novo', '/desafios/:id/editar'], async (req, res, next) => {
  const id = req.params.id ? Number(req.params.id) : null;
  const b = req.body;
  const atual = id ? await one('SELECT * FROM desafios WHERE id = ?', [id]) : null;
  const d = {
    ...(atual || {}), titulo: String(b.titulo || '').trim(), chamada: String(b.chamada || '').trim(), descricao: String(b.descricao || '').trim(),
    regulamento: String(b.regulamento || '').trim(), medalha_texto: String(b.medalha_texto || '').trim(),
    tipo: b.tipo === 'livre' ? 'livre' : 'meta',
    modalidade: ['corrida', 'ciclismo', 'ambos'].includes(b.modalidade) ? b.modalidade : 'corrida',
    meta_km: b.tipo === 'livre' ? 0 : Number(String(b.meta_km || '').replace(',', '.')), valor_centavos: u.parseReais(b.valor),
    insc_inicio: b.insc_inicio, insc_fim: b.insc_fim, duracao_dias: Math.round(Number(b.duracao_dias)),
    vagas: b.vagas ? Number(b.vagas) : null, publicado: b.publicado ? 1 : 0, slug: u.slugify(b.slug || b.titulo),
    grupo_whatsapp: null,
    categoria: (atual && atual.categoria) || (b.categoria === 'treino' ? 'treino' : 'desafio'),
    taxa_servico_pct: Number(String(b.taxa_servico_pct ?? '').replace(',', '.')),
    cert_y: Math.min(95, Math.max(5, Number(String(b.cert_y || '53').replace(',', '.')) || 53)),
    cert_cor: /^#[0-9a-fA-F]{6}$/.test(String(b.cert_cor || '')) ? b.cert_cor : '#123b1c',
    taxa_org_pct: String(b.taxa_org_pct ?? '').trim() === '' ? 0 : Number(String(b.taxa_org_pct).replace(',', '.')),
    treino_data: b.treino_data || null, treino_hora: String(b.treino_hora || '').trim() || null,
    local_nome: String(b.local_nome || '').trim() || null, local_endereco: String(b.local_endereco || '').trim() || null,
    local_mapa: String(b.local_mapa || '').trim() || null,
  };
  const treino = d.categoria === 'treino';
  if (treino) { d.tipo = 'meta'; d.meta_km = 0; d.duracao_dias = 1; }
  const volta = (erro) => render(res.status(400), 'desafio-form', { titulo: id ? 'Editar' : 'Novo', d: { ...d, valor_txt: b.valor, taxa_txt: b.taxa_servico_pct, taxa_org_txt: b.taxa_org_pct }, erro });
  try {
    if (!d.titulo) return volta(treino ? 'Dê um nome ao treino.' : 'Dê um nome ao desafio.');
    if (!treino && b.tipo !== 'livre' && !(d.meta_km > 0)) return volta('Informe a meta em km (ou escolha KM Livre).');
    if (String(b.taxa_servico_pct ?? '').trim() === '' || !(d.taxa_servico_pct >= 0 && d.taxa_servico_pct <= 50)) return volta('Informe a parte da Impulso na taxa de serviço, em % (de 0 a 50).');
    if (!(d.taxa_org_pct >= 0 && d.taxa_org_pct <= 50)) return volta('A parte da organizadora na taxa de serviço precisa ser um % de 0 a 50.');
    if (treino) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.treino_data || '')) return volta('Informe a data do treino.');
      if (!/^\d{2}:\d{2}$/.test(d.treino_hora || '')) return volta('Informe o horário do treino.');
      if (!d.local_nome) return volta('Informe o local do treino.');
      if (d.local_mapa && !/^https?:\/\//.test(d.local_mapa)) return volta('O link do mapa precisa começar com https://');
    }
    if (!(d.valor_centavos > 0)) return volta('Informe o valor da inscrição.');
    for (const k of ['insc_inicio', 'insc_fim']) if (!/^\d{4}-\d{2}-\d{2}$/.test(d[k] || '')) return volta('Preencha as datas das inscrições.');
    if (d.insc_fim < d.insc_inicio) return volta('O fim das inscrições precisa ser depois do início.');
    if (!(d.duracao_dias >= 1 && d.duracao_dias <= 365)) return volta('Informe a duração do desafio em dias (de 1 a 365).');
    // Datas gerais: do primeiro dia de inscrição até o último dia possível de quem se inscrever por último.
    d.data_inicio = d.insc_inicio;
    d.data_fim = u.somarDias(d.insc_fim, d.duracao_dias - 1);
    if (treino) {
      if (d.insc_fim > d.treino_data) return volta('As inscrições precisam fechar até o dia do treino.');
      d.data_fim = d.treino_data;
    }
    if (d.grupo_whatsapp && !/^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]+/.test(d.grupo_whatsapp)) return volta('O link do grupo precisa ser um convite do WhatsApp (começa com https://chat.whatsapp.com/).');
    if (!d.slug) return volta('Endereço do desafio inválido.');
    const dup = await one('SELECT id FROM desafios WHERE slug = ? AND id != ?', [d.slug, id || 0]);
    if (dup) return volta('Já existe um desafio com esse endereço. Mude o nome ou o endereço.');
    if (b.capa) d.capa_id = (await salvarImagem(b.capa)) || d.capa_id;
    if (b.cert_arte) d.cert_arte_id = (await salvarImagem(b.cert_arte)) || d.cert_arte_id;
    else if (b.cert_remover) d.cert_arte_id = null;
    if (b.medalha) d.medalha_id = (await salvarImagem(b.medalha)) || d.medalha_id;
    const campos = ['slug', 'titulo', 'chamada', 'descricao', 'regulamento', 'medalha_texto', 'meta_km', 'valor_centavos', 'insc_inicio', 'insc_fim', 'data_inicio', 'data_fim', 'duracao_dias', 'modalidade', 'vagas', 'capa_id', 'medalha_id', 'publicado', 'grupo_whatsapp', 'categoria', 'taxa_servico_pct', 'taxa_org_pct', 'cert_arte_id', 'cert_y', 'cert_cor', 'treino_data', 'treino_hora', 'local_nome', 'local_endereco', 'local_mapa'];
    const vals = campos.map((c) => (d[c] === undefined ? null : d[c]));
    if (id) {
      await run(`UPDATE desafios SET ${campos.map((c) => c + ' = ?').join(', ')} WHERE id = ?`, [...vals, id]);
      // Mudou a duração: ajusta o fim do período de quem já está inscrito.
      if (treino) await run('UPDATE inscricoes SET periodo_inicio = ?, periodo_fim = ? WHERE desafio_id = ? AND periodo_inicio IS NOT NULL', [d.treino_data, d.treino_data, id]);
      else await run(`UPDATE inscricoes SET periodo_fim = date(periodo_inicio, '+' || (? - 1) || ' days') WHERE desafio_id = ? AND periodo_inicio IS NOT NULL`, [d.duracao_dias, id]);
    }
    else await run(`INSERT INTO desafios (${campos.join(', ')}) VALUES (${campos.map(() => '?').join(', ')})`, vals);
    req.flash('ok', treino ? (id ? 'Treino atualizado.' : 'Treino criado.') : (id ? 'Desafio atualizado.' : 'Desafio criado.'));
    res.redirect('/admin/desafios');
  } catch (e) { console.error(e); volta('Erro ao salvar: ' + e.message); }
});
router.post('/desafios/:id/publicar', async (req, res, next) => {
  try { await run('UPDATE desafios SET publicado = 1 - publicado WHERE id = ?', [Number(req.params.id)]); res.redirect('/admin/desafios'); } catch (e) { next(e); }
});
router.post('/desafios/:id/excluir', async (req, res, next) => {
  try {
    const n = Number((await one('SELECT COUNT(*) AS n FROM inscricoes WHERE desafio_id = ?', [Number(req.params.id)])).n);
    if (n) req.flash('erro', 'Este desafio já tem inscrições e não pode ser excluído. Você pode despublicá-lo.');
    else { await run('DELETE FROM desafios WHERE id = ?', [Number(req.params.id)]); req.flash('ok', 'Desafio excluído.'); }
    res.redirect('/admin/desafios');
  } catch (e) { next(e); }
});

// ---------- Inscritos ----------
async function filtrarInscritos(qs) {
  const cond = ['1=1'], args = [];
  if (qs.desafio) { cond.push('i.desafio_id = ?'); args.push(Number(qs.desafio)); }
  if (qs.status) { cond.push('i.status = ?'); args.push(qs.status); } else cond.push("i.status != 'cancelado'");
  if (qs.busca) { const t = `%${qs.busca}%`; cond.push('(at.nome LIKE ? OR at.cpf LIKE ? OR at.email LIKE ? OR i.cidade LIKE ?)'); args.push(t, `%${u.soDigitos(qs.busca) || '#'}%`, t, t); }
  const rows = await q(`SELECT i.*, at.nome, at.cpf, at.email, at.whatsapp, at.login, at.completar, d.titulo, d.meta_km, d.categoria
    FROM inscricoes i JOIN atletas at ON at.id = i.atleta_id JOIN desafios d ON d.id = i.desafio_id
    WHERE ${cond.join(' AND ')} ORDER BY COALESCE(i.pago_em, i.criado_em) DESC LIMIT 2000`, args);
  for (const r of rows) r.prog = r.status === 'pago' ? await regras.progresso(r.id) : { km: 0, corridas: 0 };
  return rows;
}
router.get('/inscritos', async (req, res, next) => {
  try { render(res, 'inscritos', { titulo: 'Inscritos', rows: await filtrarInscritos(req.query), f: req.query, desafios: await listaDesafios() }); } catch (e) { next(e); }
});
router.get('/inscritos.csv', async (req, res, next) => {
  try {
    const rows = await filtrarInscritos(req.query);
    const linhas = [['Inscrição', 'Desafio', 'Nome', 'CPF', 'E-mail', 'WhatsApp', 'Status', 'Pagamento', 'Valor líquido Cactus', 'Taxa serviço (organizadora)', 'Taxa serviço (Impulso)', 'Taxa Mercado Pago', 'Total pago', 'Pago em', 'Km', 'Meta', 'Entrega', 'Rastreio', 'CEP', 'Rua', 'Número', 'Complemento', 'Bairro', 'Cidade', 'UF', 'Referência']];
    rows.forEach((r) => linhas.push([r.id, r.titulo, r.nome, u.formatarCpf(r.cpf), r.email, u.formatarFone(r.whatsapp), r.status, r.metodo, u.brl(r.valor_base), u.brl(r.taxa_org), u.brl(r.taxa_plataforma), u.brl(r.taxa_mp), u.brl(r.total), u.dataHoraBR(r.pago_em), u.km(r.prog.km), u.km(r.meta_km), u.STATUS_ENTREGA[r.entrega_status], r.rastreio, r.cep, r.rua, r.numero, r.complemento, r.bairro, r.cidade, r.uf, r.referencia]));
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="inscritos.csv"').send(u.csv(linhas));
  } catch (e) { next(e); }
});
// ---------- Conferir WhatsApp (pedido de entrada no grupo) ----------
router.get('/conferir', async (req, res, next) => {
  try {
    const fone = u.soDigitos(req.query.fone || '');
    let achados = null;
    if (fone.length >= 8) {
      // Compara os 8 últimos dígitos: ignora +55, DDD com 0 e o 9 extra do celular.
      const fim = fone.slice(-8);
      achados = await q(`SELECT i.id, i.status, i.pago_em, i.periodo_inicio, i.periodo_fim, at.nome, at.whatsapp, d.titulo, d.grupo_whatsapp
        FROM inscricoes i JOIN atletas at ON at.id = i.atleta_id JOIN desafios d ON d.id = i.desafio_id
        WHERE substr(at.whatsapp, -8) = ? ORDER BY (i.status = 'pago') DESC, i.id DESC`, [fim]);
    }
    render(res, 'conferir', { titulo: 'Conferir WhatsApp', fone: req.query.fone || '', achados });
  } catch (e) { next(e); }
});

// ---------- Inscrição manual (feita pela organização) ----------
router.get('/inscritos/nova', async (req, res, next) => {
  try {
    const desafios = await q('SELECT id, titulo, valor_centavos, duracao_dias, categoria FROM desafios ORDER BY categoria, data_inicio DESC');
    render(res, 'inscricao-manual', { titulo: 'Inscrição manual', desafios, b: { desafio: req.query.desafio || '', inicio: u.hojeISO(), pago: '1' }, erro: null });
  } catch (e) { next(e); }
});
router.post('/inscritos/nova', async (req, res, next) => {
  const b = req.body;
  const desafios = await q('SELECT id, titulo, valor_centavos, duracao_dias, categoria FROM desafios ORDER BY categoria, data_inicio DESC').catch(() => []);
  const erro = (msg) => render(res.status(400), 'inscricao-manual', { titulo: 'Inscrição manual', desafios, b, erro: msg });
  try {
    const d = await one('SELECT * FROM desafios WHERE id = ?', [Number(b.desafio)]);
    if (!d) return erro('Escolha o desafio.');
    const nome = String(b.nome || '').trim(), cpf = u.soDigitos(b.cpf), email = String(b.email || '').trim().toLowerCase(), whats = u.soDigitos(b.whatsapp);
    if (nome.length < 3) return erro('Informe o nome completo.');
    if (!u.cpfValido(cpf)) return erro('CPF inválido.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return erro('E-mail inválido.');
    if (whats.length < 10) return erro('WhatsApp inválido.');
    const inicio = u.ehTreino(d) && d.treino_data ? d.treino_data : (/^\d{4}-\d{2}-\d{2}$/.test(b.inicio || '') ? b.inicio : u.hojeISO());
    const valor = String(b.valor || '').trim() === '' ? d.valor_centavos : u.parseReais(b.valor);
    if (!(valor >= 0)) return erro('Valor inválido.');

    // Atleta: reaproveita a conta se já existir (por CPF ou e-mail)
    let atleta = await one('SELECT * FROM atletas WHERE cpf = ? OR email = ?', [cpf, email]);
    let senha = null;
    if (atleta) {
      if (atleta.cpf !== cpf && atleta.email === email) return erro('Este e-mail já é de outro atleta (CPF diferente).');
      if (b.nova_senha) { senha = crypto.randomBytes(4).toString('hex'); await run('UPDATE atletas SET senha_hash = ? WHERE id = ?', [await bcrypt.hash(senha, 10), atleta.id]); }
    } else {
      senha = crypto.randomBytes(4).toString('hex');
      const r = await run('INSERT INTO atletas (nome, cpf, email, whatsapp, senha_hash) VALUES (?, ?, ?, ?, ?)', [nome, cpf, email, whats, await bcrypt.hash(senha, 10)]);
      atleta = { id: r.lastId };
    }
    const ex = await one('SELECT * FROM inscricoes WHERE desafio_id = ? AND atleta_id = ?', [d.id, atleta.id]);
    if (ex && ex.status === 'pago') return erro('Este atleta já está inscrito e pago neste desafio.');

    const v = u.calcularInscricao(valor, d.taxa_servico_pct, 0, d.taxa_org_pct);
    const end = [u.soDigitos(b.cep), b.rua || '', b.numero || '', b.complemento || '', b.bairro || '', b.cidade || '', String(b.uf || '').toUpperCase().slice(0, 2), b.referencia || ''];
    const pago = Boolean(b.pago);
    const fim = u.somarDias(inicio, (d.duracao_dias || 1) - 1);
    let inscId;
    if (ex) {
      inscId = ex.id;
      await run(`UPDATE inscricoes SET status = ?, metodo = 'manual', valor_base = ?, taxa_plataforma = ?, taxa_org = ?, taxa_mp = 0, total = ?, cep = ?, rua = ?, numero = ?, complemento = ?, bairro = ?, cidade = ?, uf = ?, referencia = ?,
        pago_em = ${pago ? "datetime('now')" : 'NULL'}, periodo_inicio = ?, periodo_fim = ? WHERE id = ?`,
      [pago ? 'pago' : 'pendente', v.valor_base, v.taxa_plataforma, v.taxa_org, v.total, ...end, pago ? inicio : null, pago ? fim : null, inscId]);
    } else {
      const r = await run(`INSERT INTO inscricoes (desafio_id, atleta_id, status, metodo, valor_base, taxa_plataforma, taxa_org, taxa_mp, total, cep, rua, numero, complemento, bairro, cidade, uf, referencia, pago_em, periodo_inicio, periodo_fim)
        VALUES (?, ?, ?, 'manual', ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${pago ? "datetime('now')" : 'NULL'}, ?, ?)`,
      [d.id, atleta.id, pago ? 'pago' : 'pendente', v.valor_base, v.taxa_plataforma, v.taxa_org, v.total, ...end, pago ? inicio : null, pago ? fim : null]);
      inscId = r.lastId;
    }
    if (senha) req.session.novaSenha = senha;
    req.flash('ok', `Inscrição criada${pago ? ` e marcada como paga — começa em ${u.dataBR(inicio)}` : ''}.${senha ? ' Envie o login ao atleta pelo WhatsApp.' : ' O atleta já tinha conta: ele entra com a senha que já usa.'}`);
    res.redirect(`/admin/inscritos/${inscId}`);
  } catch (e) { console.error(e); erro('Não foi possível salvar: ' + e.message); }
});

// ---------- Inscrição em lote: só os nomes; cada atleta completa o cadastro no 1º acesso ----------
router.get('/inscritos/lote', async (req, res, next) => {
  try {
    const desafios = await q('SELECT id, titulo, valor_centavos, duracao_dias, categoria FROM desafios ORDER BY categoria, data_inicio DESC');
    render(res, 'inscricao-lote', { titulo: 'Inscrição em lote', desafios, b: { desafio: req.query.desafio || '', inicio: u.hojeISO(), pago: '1' }, erro: null, criados: null });
  } catch (e) { next(e); }
});
router.post('/inscritos/lote', async (req, res, next) => {
  const b = req.body;
  const desafios = await q('SELECT id, titulo, valor_centavos, duracao_dias, categoria FROM desafios ORDER BY categoria, data_inicio DESC').catch(() => []);
  const tela = (extra) => render(res, 'inscricao-lote', { titulo: 'Inscrição em lote', desafios, b, erro: null, criados: null, ...extra });
  try {
    const d = await one('SELECT * FROM desafios WHERE id = ?', [Number(b.desafio)]);
    if (!d) return tela({ erro: 'Escolha o desafio.' });
    const nomes = String(b.nomes || '').split(/\r?\n/).map((n) => n.trim().replace(/\s+/g, ' ')).filter((n) => n.length >= 2).slice(0, 200);
    if (!nomes.length) return tela({ erro: 'Escreva pelo menos um nome (um por linha).' });
    const inicio = u.ehTreino(d) && d.treino_data ? d.treino_data : (/^\d{4}-\d{2}-\d{2}$/.test(b.inicio || '') ? b.inicio : u.hojeISO());
    const valor = String(b.valor || '').trim() === '' ? d.valor_centavos : u.parseReais(b.valor);
    if (!(valor >= 0)) return tela({ erro: 'Valor inválido.' });
    const pago = Boolean(b.pago);
    const fim = u.somarDias(inicio, (d.duracao_dias || 1) - 1);
    const v = u.calcularInscricao(valor, d.taxa_servico_pct, 0, d.taxa_org_pct);
    const criados = [];
    for (const nome of nomes) {
      const base = u.slugify(nome).replace(/-/g, '.').slice(0, 30) || 'atleta';
      let login = base, n = 1;
      while (await one('SELECT id FROM atletas WHERE login = ? OR email = ?', [login, login])) login = `${base}${++n}`;
      const senha = String(crypto.randomInt(100000, 1000000));
      const r = await run('INSERT INTO atletas (nome, cpf, email, whatsapp, senha_hash, login, completar) VALUES (?, ?, ?, \'\', ?, ?, 1)',
        [nome, `L:${login}`, `${login}${u.EMAIL_PROVISORIO}`, await bcrypt.hash(senha, 10), login]);
      const ri = await run(`INSERT INTO inscricoes (desafio_id, atleta_id, status, metodo, valor_base, taxa_plataforma, taxa_org, taxa_mp, total, pago_em, periodo_inicio, periodo_fim)
        VALUES (?, ?, ?, 'manual', ?, ?, ?, 0, ?, ${pago ? "datetime('now')" : 'NULL'}, ?, ?)`,
      [d.id, r.lastId, pago ? 'pago' : 'pendente', v.valor_base, v.taxa_plataforma, v.taxa_org, v.total, pago ? inicio : null, pago ? fim : null]);
      criados.push({ nome, login, senha, inscId: ri.lastId });
    }
    const msg = (c) => `Olá, ${c.nome.split(' ')[0]}! Sua inscrição no desafio ${d.titulo} da Cactus Running está ${pago ? 'confirmada' : 'registrada'}.${pago ? ` Seu desafio começa em ${u.dataBR(inicio)} e vai até ${u.dataBR(fim)}.` : ''}\n\nAcesse ${siteUrl(req)}/entrar\nLogin: ${c.login}\nSenha: ${c.senha}\n\nNo primeiro acesso, complete seus dados (CPF, e-mail, WhatsApp e endereço para a medalha). Depois é só registrar seus km!`;
    criados.forEach((c) => { c.mensagem = msg(c); });
    tela({ criados, d, inicio, fim, pago });
  } catch (e) { console.error(e); tela({ erro: 'Não foi possível salvar: ' + e.message }); }
});

// ---------- Ranking (km percorridos) ----------
router.get('/ranking', async (req, res, next) => {
  try {
    const desafios = await listaDesafios(true);
    const id = Number(req.query.desafio) || (desafios[0] && desafios[0].id);
    const d = id ? await one('SELECT * FROM desafios WHERE id = ?', [id]) : null;
    let rows = d ? await regras.ranking(d.id, 5000) : [];
    if (rows.length) {
      const extra = await q(`SELECT i.id, at.whatsapp, i.entrega_status, i.periodo_inicio, i.periodo_fim FROM inscricoes i JOIN atletas at ON at.id = i.atleta_id WHERE i.desafio_id = ? AND i.status = 'pago'`, [d.id]);
      const m = new Map(extra.map((x) => [x.id, x]));
      rows = rows.map((r) => ({ ...r, ...m.get(r.inscricao_id) }));
    }
    if (req.query.csv) {
      const linhas = [['Posição', 'Atleta', 'Cidade', 'UF', 'Km', 'Meta', 'Situação', 'Período']];
      rows.forEach((r) => linhas.push([r.posicao, r.nome, r.cidade, r.uf, u.km(r.km), u.livre(d) ? 'KM Livre' : u.km(d.meta_km), u.STATUS_ENTREGA[r.entrega_status], r.periodo_inicio ? `${u.dataBR(r.periodo_inicio)} a ${u.dataBR(r.periodo_fim)}` : '']));
      return res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="ranking.csv"').send(u.csv(linhas));
    }
    const totalKm = rows.reduce((s, r) => s + r.km, 0);
    render(res, 'ranking', { titulo: 'Ranking', desafios, d, rows, totalKm, f: { desafio: d ? d.id : '' } });
  } catch (e) { next(e); }
});

router.get('/inscritos/:id', async (req, res, next) => {
  try {
    const i = await one(`SELECT i.*, at.nome, at.cpf, at.email, at.whatsapp, d.titulo, d.slug, d.meta_km, d.modalidade, d.categoria, d.treino_data, COALESCE(i.periodo_inicio, d.data_inicio) AS data_inicio, COALESCE(i.periodo_fim, d.data_fim) AS data_fim FROM inscricoes i JOIN atletas at ON at.id = i.atleta_id JOIN desafios d ON d.id = i.desafio_id WHERE i.id = ?`, [Number(req.params.id)]);
    if (!i) return res.redirect('/admin/inscritos');
    const atividades = await q('SELECT * FROM atividades WHERE inscricao_id = ? ORDER BY data DESC, id DESC', [i.id]);
    render(res, 'inscrito', { titulo: i.nome, i, atividades, prog: await regras.progresso(i.id), novaSenha: req.session.novaSenha || null, siteUrl: siteUrl(req) });
    delete req.session.novaSenha;
  } catch (e) { next(e); }
});
router.post('/inscritos/:id/acao', async (req, res, next) => {
  const id = Number(req.params.id);
  const volta = `/admin/inscritos/${id}`;
  try {
    const i = await one('SELECT * FROM inscricoes WHERE id = ?', [id]);
    if (!i) return res.redirect('/admin/inscritos');
    switch (req.body.acao) {
      case 'verificar': {
        const st = await regras.verificarInscricao(i);
        req.flash(st === 'pago' ? 'ok' : 'info', st === 'pago' ? 'Pagamento confirmado pelo Mercado Pago.' : 'O Mercado Pago ainda não mostra pagamento aprovado para esta inscrição.');
        break;
      }
      case 'confirmar':
        await regras.confirmarPagamento(id, null, i.metodo || 'manual');
        req.flash('ok', 'Pagamento confirmado manualmente.');
        break;
      case 'reverter':
        await run("UPDATE inscricoes SET status = 'pendente', pago_em = NULL WHERE id = ?", [id]);
        req.flash('ok', 'Confirmação desfeita. A inscrição voltou para pendente.');
        break;
      case 'cancelar':
        await run("UPDATE inscricoes SET status = 'cancelado' WHERE id = ?", [id]);
        req.flash('ok', 'Inscrição cancelada.');
        break;
      case 'senha': {
        const nova = crypto.randomBytes(4).toString('hex');
        await run('UPDATE atletas SET senha_hash = ? WHERE id = ?', [await bcrypt.hash(nova, 10), i.atleta_id]);
        req.session.novaSenha = nova;
        req.flash('ok', 'Senha provisória gerada. Envie ao atleta pelo WhatsApp.');
        break;
      }
      case 'periodo': {
        const d = await one('SELECT duracao_dias, categoria FROM desafios WHERE id = ?', [i.desafio_id]);
        if (u.ehTreino(d)) { req.flash('erro', 'Treino presencial não tem período: a data é a do treino.'); break; }
        const ini = String(req.body.periodo_inicio || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(ini)) { req.flash('erro', 'Informe uma data válida.'); break; }
        await run('UPDATE inscricoes SET periodo_inicio = ?, periodo_fim = ? WHERE id = ?', [ini, u.somarDias(ini, ((d && d.duracao_dias) || 1) - 1), id]);
        await regras.atualizarConclusao(id);
        req.flash('ok', `Período ajustado: começa em ${u.dataBR(ini)}.`);
        break;
      }
      case 'endereco': {
        const b = req.body;
        await run('UPDATE inscricoes SET cep = ?, rua = ?, numero = ?, complemento = ?, bairro = ?, cidade = ?, uf = ?, referencia = ? WHERE id = ?',
          [u.soDigitos(b.cep), b.rua, b.numero, b.complemento, b.bairro, b.cidade, String(b.uf || '').toUpperCase().slice(0, 2), b.referencia, id]);
        req.flash('ok', 'Endereço atualizado.');
        break;
      }
      default: break;
    }
    res.redirect(volta);
  } catch (e) { req.flash('erro', e.message); res.redirect(volta); }
});

// ---------- Validação de km ----------
router.get('/validacao', async (req, res, next) => {
  try {
    const args = []; let filtro = '';
    if (req.query.desafio) { filtro = 'AND i.desafio_id = ?'; args.push(Number(req.query.desafio)); }
    const pend = await q(`SELECT a.*, at.nome, at.whatsapp, d.titulo, COALESCE(i.periodo_inicio, d.data_inicio) AS data_inicio, COALESCE(i.periodo_fim, d.data_fim) AS data_fim, i.id AS insc_id
      FROM atividades a JOIN inscricoes i ON i.id = a.inscricao_id JOIN atletas at ON at.id = i.atleta_id JOIN desafios d ON d.id = i.desafio_id
      WHERE a.origem = 'manual' ${filtro} ORDER BY a.criado_em DESC LIMIT 100`, args);
    render(res, 'validacao', { titulo: 'Conferência de km', pend, f: req.query, desafios: await listaDesafios(true) });
  } catch (e) { next(e); }
});
router.post('/validacao/:id', async (req, res, next) => {
  try {
    const a = await one('SELECT * FROM atividades WHERE id = ?', [Number(req.params.id)]);
    if (a) {
      if (req.body.acao === 'aprovar') {
        const kmv = req.body.km ? Math.round(Number(String(req.body.km).replace(',', '.')) * 100) / 100 : a.km;
        await run("UPDATE atividades SET status = 'aprovado', km = ?, motivo = NULL WHERE id = ?", [kmv > 0 ? kmv : a.km, a.id]);
      } else {
        await run("UPDATE atividades SET status = 'recusado', motivo = ? WHERE id = ?", [String(req.body.motivo || 'Comprovante não confere').slice(0, 200), a.id]);
      }
      await regras.atualizarConclusao(a.inscricao_id);
    }
    res.redirect(req.body.voltar && String(req.body.voltar).startsWith('/admin') ? req.body.voltar : '/admin/validacao');
  } catch (e) { next(e); }
});
router.post('/atividades/:id/revisar', async (req, res, next) => {
  try {
    const a = await one('SELECT * FROM atividades WHERE id = ?', [Number(req.params.id)]);
    if (a) {
      if (req.body.acao === 'excluir') await run('DELETE FROM atividades WHERE id = ?', [a.id]);
      else await run("UPDATE atividades SET status = ?, motivo = ? WHERE id = ?", [req.body.acao === 'aprovar' ? 'aprovado' : 'recusado', req.body.acao === 'aprovar' ? null : 'Revisado pela organização', a.id]);
      await regras.atualizarConclusao(a.inscricao_id);
    }
    res.redirect(`/admin/inscritos/${a ? a.inscricao_id : ''}`);
  } catch (e) { next(e); }
});
router.post('/inscritos/:id/km', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const kmv = Math.round(Number(String(req.body.km || '').replace(',', '.')) * 100) / 100;
    if (kmv > 0 && /^\d{4}-\d{2}-\d{2}$/.test(req.body.data || '')) {
      const dm = await one('SELECT d.modalidade FROM inscricoes i JOIN desafios d ON d.id = i.desafio_id WHERE i.id = ?', [id]);
      const modD = u.modalidade(dm);
      const mod = modD === 'ambos' ? (req.body.modalidade === 'ciclismo' ? 'ciclismo' : 'corrida') : modD;
      await run("INSERT INTO atividades (inscricao_id, data, km, origem, modalidade, status) VALUES (?, ?, ?, 'painel', ?, 'aprovado')", [id, req.body.data, kmv, mod]);
      await regras.atualizarConclusao(id);
      req.flash('ok', 'Km lançados.');
    } else req.flash('erro', 'Informe data e km válidos.');
    res.redirect(`/admin/inscritos/${id}`);
  } catch (e) { next(e); }
});

// ---------- Envio das medalhas ----------
// Agrupado por estado e cidade para facilitar a separação e a postagem.
const norm = (t) => String(t || '').trim().toUpperCase();
async function filtrarEnvios(qs) {
  const cond = ["i.status = 'pago'", "i.entrega_status != 'correndo'"], args = [];
  if (qs.desafio) { cond.push('i.desafio_id = ?'); args.push(Number(qs.desafio)); }
  if (qs.entrega) { cond.push('i.entrega_status = ?'); args.push(qs.entrega); }
  if (qs.uf) { cond.push('UPPER(TRIM(i.uf)) = ?'); args.push(norm(qs.uf)); }
  if (qs.cidade) { cond.push('UPPER(TRIM(i.cidade)) = ?'); args.push(norm(qs.cidade)); }
  return q(`SELECT i.*, at.nome, at.cpf, at.whatsapp, at.email, d.titulo FROM inscricoes i JOIN atletas at ON at.id = i.atleta_id JOIN desafios d ON d.id = i.desafio_id
    WHERE ${cond.join(' AND ')} ORDER BY UPPER(TRIM(i.uf)), UPPER(TRIM(i.cidade)),
    CASE i.entrega_status WHEN 'concluiu' THEN 0 WHEN 'separando' THEN 1 WHEN 'enviada' THEN 2 ELSE 3 END, at.nome`, args);
}
function agrupar(rows) {
  const estados = [];
  for (const r of rows) {
    const uf = norm(r.uf) || '—', cid = norm(r.cidade) || 'SEM CIDADE';
    let e = estados.find((x) => x.uf === uf);
    if (!e) { e = { uf, total: 0, pendentes: 0, cidades: [] }; estados.push(e); }
    let c = e.cidades.find((x) => x.chave === cid);
    if (!c) { c = { chave: cid, nome: String(r.cidade || 'Sem cidade').trim(), total: 0, pendentes: 0, itens: [] }; e.cidades.push(c); }
    const pend = ['concluiu', 'separando'].includes(r.entrega_status) ? 1 : 0;
    c.itens.push(r); c.total += 1; c.pendentes += pend; e.total += 1; e.pendentes += pend;
  }
  return estados;
}
router.get('/envios', async (req, res, next) => {
  try {
    const rows = await filtrarEnvios(req.query);
    // opções dos filtros (sem o filtro de estado/cidade aplicado)
    const base = await filtrarEnvios({ desafio: req.query.desafio, entrega: req.query.entrega });
    const ufs = [...new Set(base.map((r) => norm(r.uf)).filter(Boolean))].sort();
    const cidades = [...new Map(base.filter((r) => !req.query.uf || norm(r.uf) === norm(req.query.uf)).map((r) => [norm(r.cidade), String(r.cidade || '').trim()])).entries()]
      .filter(([k]) => k).sort((a, b) => a[0].localeCompare(b[0])).map(([chave, nome]) => ({ chave, nome }));
    render(res, 'envios', { titulo: 'Envio das medalhas', rows, grupos: agrupar(rows), resumo: agrupar(base), ufs, cidades, f: req.query, desafios: await listaDesafios(true) });
  } catch (e) { next(e); }
});
router.get('/envios.csv', async (req, res, next) => {
  try {
    const rows = await filtrarEnvios(req.query);
    const linhas = [['UF', 'Cidade', 'Inscrição', 'Desafio', 'Destinatário', 'CPF', 'WhatsApp', 'CEP', 'Rua', 'Número', 'Complemento', 'Bairro', 'Referência', 'Status', 'Rastreio', 'Concluiu em']];
    rows.forEach((r) => linhas.push([norm(r.uf), String(r.cidade || '').trim(), r.id, r.titulo, r.nome, u.formatarCpf(r.cpf), u.formatarFone(r.whatsapp), r.cep, r.rua, r.numero, r.complemento, r.bairro, r.referencia, u.STATUS_ENTREGA[r.entrega_status], r.rastreio, u.dataHoraBR(r.concluido_em)]));
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="lista-de-envio.csv"').send(u.csv(linhas));
  } catch (e) { next(e); }
});
const voltaEnvios = (b) => '/admin/envios?' + new URLSearchParams({ desafio: b.f_desafio || '', entrega: b.f_entrega || '', uf: b.f_uf || '', cidade: b.f_cidade || '' }).toString() + (b.ancora ? '#' + encodeURIComponent(b.ancora) : '');
router.post('/envios/lote', async (req, res, next) => {
  try {
    const st = ['concluiu', 'separando', 'enviada', 'entregue'].includes(req.body.entrega_status) ? req.body.entrega_status : null;
    const ids = String(req.body.ids || '').split(',').map(Number).filter((n) => n > 0);
    if (st && ids.length) {
      await run(`UPDATE inscricoes SET entrega_status = ? WHERE status = 'pago' AND entrega_status != 'correndo' AND id IN (${ids.map(() => '?').join(',')})`, [st, ...ids]);
      req.flash('ok', `${ids.length} medalha(s) atualizada(s) para “${u.STATUS_ENTREGA[st].split(' —')[0]}”.`);
    }
    res.redirect(voltaEnvios(req.body));
  } catch (e) { next(e); }
});
router.post('/envios/:id', async (req, res, next) => {
  try {
    const st = ['concluiu', 'separando', 'enviada', 'entregue'].includes(req.body.entrega_status) ? req.body.entrega_status : 'concluiu';
    await run('UPDATE inscricoes SET entrega_status = ?, rastreio = ? WHERE id = ? AND status = \'pago\'', [st, String(req.body.rastreio || '').trim() || null, Number(req.params.id)]);
    req.flash('ok', 'Entrega atualizada.');
    res.redirect(voltaEnvios(req.body));
  } catch (e) { next(e); }
});

// ---------- Financeiro ----------
router.get('/financeiro', async (req, res, next) => {
  try {
    const linhas = await q(`SELECT d.id, d.titulo, d.valor_centavos, d.taxa_servico_pct, d.taxa_org_pct, d.categoria,
        COALESCE(SUM(i.taxa_org), 0) AS org,
        COUNT(i.id) AS pagos,
        SUM(CASE WHEN i.metodo = 'pix' THEN 1 ELSE 0 END) AS pix,
        SUM(CASE WHEN i.metodo = 'cartao' THEN 1 ELSE 0 END) AS cartao,
        COALESCE(SUM(i.valor_base), 0) AS cactus, COALESCE(SUM(i.taxa_plataforma), 0) AS plataforma,
        COALESCE(SUM(i.taxa_mp), 0) AS mpago, COALESCE(SUM(i.total), 0) AS total
      FROM desafios d LEFT JOIN inscricoes i ON i.desafio_id = d.id AND i.status = 'pago'
      GROUP BY d.id ORDER BY d.data_inicio DESC`);
    const tot = linhas.reduce((t, l) => { for (const k of ['pagos', 'cactus', 'org', 'plataforma', 'mpago', 'total']) t[k] = (t[k] || 0) + Number(l[k] || 0); return t; }, {});
    render(res, 'financeiro', { titulo: 'Financeiro', linhas, tot, taxas: await u.taxas() });
  } catch (e) { next(e); }
});

// ---------- Avisos ----------
router.get('/avisos', async (req, res, next) => {
  try {
    const avisos = await q('SELECT a.*, d.titulo AS desafio FROM avisos a LEFT JOIN desafios d ON d.id = a.desafio_id ORDER BY a.criado_em DESC');
    render(res, 'avisos', { titulo: 'Avisos aos atletas', avisos, desafios: await listaDesafios() });
  } catch (e) { next(e); }
});
router.post('/avisos', async (req, res, next) => {
  try {
    if (req.body.titulo && req.body.texto) {
      await run('INSERT INTO avisos (desafio_id, titulo, texto) VALUES (?, ?, ?)', [req.body.desafio ? Number(req.body.desafio) : null, req.body.titulo.trim(), req.body.texto.trim()]);
      req.flash('ok', 'Aviso publicado.');
    }
    res.redirect('/admin/avisos');
  } catch (e) { next(e); }
});
router.post('/avisos/:id/excluir', async (req, res, next) => {
  try { await run('DELETE FROM avisos WHERE id = ?', [Number(req.params.id)]); res.redirect('/admin/avisos'); } catch (e) { next(e); }
});

// ---------- Configurações e Mercado Pago ----------
router.get('/configuracoes', async (req, res, next) => {
  try {
    const admins = res.locals.admin.papel === 'master' ? await q('SELECT id, nome, email, papel, criado_em FROM admins ORDER BY papel DESC, id') : [];
    render(res, 'configuracoes', { titulo: 'Configurações', mpConta: await mp.conta(), oauth: mp.oauthDisponivel(), taxas: await u.taxas(), admins, musica: { nome: await getConfig('musica_nome'), ativa: (await getConfig('musica_ativa')) === '1', versao: await getConfig('musica_versao') }, baseUrl: process.env.BASE_URL || '', zapResp: (await getConfig('whatsapp_responsavel')) || process.env.CACTUS_WHATSAPP || '' });
  } catch (e) { next(e); }
});
// ---------- Música de fundo do site ----------
router.post('/musica/parte', async (req, res) => {
  try {
    const i = Number(req.body.i), total = Number(req.body.total), dados = String(req.body.dados || '');
    if (!(i >= 0 && total > 0 && total <= 40 && i < total) || !/^[A-Za-z0-9+/=]+$/.test(dados)) return res.status(400).json({ erro: 'Parte inválida' });
    if (i === 0) await run('DELETE FROM musica_partes');
    await run('INSERT OR REPLACE INTO musica_partes (ordem, dados) VALUES (?, ?)', [i, dados]);
    if (i === total - 1) {
      const n = await one('SELECT COUNT(*) AS n FROM musica_partes');
      if (Number(n.n) !== total) return res.status(400).json({ erro: 'O envio ficou incompleto. Tente de novo.' });
      await setConfig('musica_nome', String(req.body.nome || 'música').slice(0, 120));
      await setConfig('musica_versao', String(Date.now()));
      await setConfig('musica_ativa', '1');
    }
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ erro: e.message }); }
});
router.post('/musica/ativar', async (req, res) => {
  await setConfig('musica_ativa', req.body.ativa === '1' && (await getConfig('musica_versao')) ? '1' : '0');
  req.flash('ok', req.body.ativa === '1' ? 'Música ligada no site.' : 'Música desligada no site.');
  res.redirect('/admin/configuracoes#musica');
});

router.get('/mercadopago/conectar', (req, res) => {
  if (!mp.oauthDisponivel()) { req.flash('erro', 'A Impulso Esportivo ainda não configurou a aplicação do Mercado Pago (MP_CLIENT_ID / MP_CLIENT_SECRET).'); return res.redirect('/admin/configuracoes'); }
  const state = crypto.randomBytes(12).toString('hex');
  req.session.mpState = state;
  res.redirect(mp.urlConectar(state));
});
router.get('/mercadopago/retorno', async (req, res) => {
  try {
    if (!req.query.code || req.query.state !== req.session.mpState) throw new Error('Conexão cancelada ou expirada. Tente de novo.');
    await mp.trocarCodigo(req.query.code);
    req.flash('ok', 'Conta do Mercado Pago conectada! As inscrições já caem direto na conta da Cactus.');
  } catch (e) { req.flash('erro', e.message); }
  res.redirect('/admin/configuracoes');
});
router.post('/mercadopago/desconectar', async (req, res) => {
  await mp.desconectar();
  req.flash('ok', 'Conta do Mercado Pago desconectada. A plataforma voltou ao modo demonstração.');
  res.redirect('/admin/configuracoes');
});
router.post('/configuracoes/whatsapp', async (req, res) => {
  const n = u.soDigitos(req.body.whatsapp);
  if (n.length < 10 || n.length > 13) { req.flash('erro', 'WhatsApp inválido. Coloque com DDD, ex.: (81) 99999-9999.'); return res.redirect('/admin/configuracoes#whatsapp'); }
  await setConfig('whatsapp_responsavel', n);
  req.flash('ok', 'WhatsApp do responsável salvo. Os comprovantes vão para esse número.');
  res.redirect('/admin/configuracoes#whatsapp');
});
router.post('/configuracoes/frete', async (req, res) => {
  const b = req.body, faixas = {};
  for (const [k] of u.FAIXAS_FRETE) {
    const txt = String(b['valor_' + k] || '').trim();
    faixas[k] = { valor: txt === '' ? null : u.parseReais(txt), prazo: String(b['prazo_' + k] || '').trim().slice(0, 40) };
    if (txt !== '' && !(faixas[k].valor >= 0)) { req.flash('erro', 'Confira os valores do frete (ex.: 18,50).'); return res.redirect('/admin/configuracoes#frete'); }
  }
  const origem = String(b.origem || 'PE').trim().toUpperCase().slice(0, 2);
  await setConfig('frete_tabela', JSON.stringify({ origem: u.REGIAO_UF[origem] ? origem : 'PE', faixas }));
  req.flash('ok', 'Tabela de frete salva. O cálculo pelo CEP já usa os novos valores.');
  res.redirect('/admin/configuracoes#frete');
});
router.post('/configuracoes/taxas', async (req, res) => {
  const pix = Number(String(req.body.pix || '').replace(',', '.'));
  if (pix >= 0 && pix < 20) { await setConfig('taxa_mp_pix', pix); req.flash('ok', 'Taxas do Mercado Pago atualizadas. Valem para as próximas inscrições.'); }
  else req.flash('erro', 'Informe taxas válidas.');
  res.redirect('/admin/configuracoes');
});
router.post('/administradores', precisaMaster, async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), senha = String(req.body.senha || '');
  if (!req.body.nome || !/^[^\s@]+@[^\s@]+$/.test(email) || senha.length < 6) req.flash('erro', 'Preencha nome, e-mail e uma senha de pelo menos 6 caracteres.');
  else if (await one('SELECT id FROM admins WHERE email = ?', [email])) req.flash('erro', 'Esse e-mail já é administrador.');
  else { await run("INSERT INTO admins (nome, email, senha_hash, papel) VALUES (?, ?, ?, 'admin')", [req.body.nome.trim(), email, await bcrypt.hash(senha, 10)]); req.flash('ok', 'Acesso criado. Envie o e-mail e a senha para a pessoa.'); }
  res.redirect('/admin/configuracoes');
});
router.post('/administradores/:id/excluir', precisaMaster, async (req, res) => {
  const alvo = await one('SELECT id, papel FROM admins WHERE id = ?', [Number(req.params.id)]);
  if (!alvo || alvo.papel === 'master') req.flash('erro', 'O usuário master não pode ser removido.');
  else { await run('DELETE FROM admins WHERE id = ?', [alvo.id]); req.flash('ok', 'Acesso removido.'); }
  res.redirect('/admin/configuracoes');
});
router.post('/administradores/:id/senha', precisaMaster, async (req, res) => {
  const alvo = await one('SELECT id, papel FROM admins WHERE id = ?', [Number(req.params.id)]);
  if (!alvo || alvo.papel === 'master') req.flash('erro', 'Use "Minha senha" para trocar a senha do master.');
  else if (String(req.body.senha || '').length < 6) req.flash('erro', 'A nova senha precisa ter pelo menos 6 caracteres.');
  else { await run('UPDATE admins SET senha_hash = ? WHERE id = ?', [await bcrypt.hash(req.body.senha, 10), alvo.id]); req.flash('ok', 'Senha do acesso redefinida.'); }
  res.redirect('/admin/configuracoes');
});
router.post('/minha-senha', async (req, res) => {
  const a = await one('SELECT senha_hash FROM admins WHERE id = ?', [req.session.adminId]);
  if (!(await bcrypt.compare(String(req.body.atual || ''), a.senha_hash))) req.flash('erro', 'Senha atual incorreta.');
  else if (String(req.body.nova || '').length < 6) req.flash('erro', 'A nova senha precisa ter pelo menos 6 caracteres.');
  else { await run('UPDATE admins SET senha_hash = ? WHERE id = ?', [await bcrypt.hash(req.body.nova, 10), req.session.adminId]); req.flash('ok', 'Senha alterada.'); }
  res.redirect('/admin/configuracoes');
});

module.exports = router;
