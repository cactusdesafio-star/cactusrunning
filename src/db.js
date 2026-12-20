// Banco de dados: Turso (libSQL) em produção, arquivo SQLite local em desenvolvimento.
const { createClient } = require('@libsql/client');

const url = process.env.TURSO_DATABASE_URL || 'file:./dados.db';
const db = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN || undefined });

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS config (chave TEXT PRIMARY KEY, valor TEXT)`,
  `CREATE TABLE IF NOT EXISTS sessoes (sid TEXT PRIMARY KEY, dados TEXT NOT NULL, expira INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS admins (
     id INTEGER PRIMARY KEY AUTOINCREMENT, nome TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
     senha_hash TEXT NOT NULL, papel TEXT NOT NULL DEFAULT 'admin', criado_em TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS midias (
     id INTEGER PRIMARY KEY AUTOINCREMENT, mime TEXT NOT NULL, dados TEXT NOT NULL, privado INTEGER NOT NULL DEFAULT 0,
     criado_em TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS musica_partes (ordem INTEGER PRIMARY KEY, dados TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS desafios (
     id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, titulo TEXT NOT NULL,
     chamada TEXT, descricao TEXT, regulamento TEXT, medalha_texto TEXT,
     meta_km REAL NOT NULL, valor_centavos INTEGER NOT NULL,
     insc_inicio TEXT NOT NULL, insc_fim TEXT NOT NULL,
     data_inicio TEXT NOT NULL, data_fim TEXT NOT NULL, duracao_dias INTEGER, modalidade TEXT NOT NULL DEFAULT 'corrida',
     vagas INTEGER, capa_id INTEGER, medalha_id INTEGER,
     publicado INTEGER NOT NULL DEFAULT 0, criado_em TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS atletas (
     id INTEGER PRIMARY KEY AUTOINCREMENT, nome TEXT NOT NULL, cpf TEXT NOT NULL UNIQUE,
     email TEXT NOT NULL UNIQUE, whatsapp TEXT NOT NULL, senha_hash TEXT NOT NULL,
     criado_em TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS inscricoes (
     id INTEGER PRIMARY KEY AUTOINCREMENT, desafio_id INTEGER NOT NULL, atleta_id INTEGER NOT NULL,
     status TEXT NOT NULL DEFAULT 'pendente', metodo TEXT,
     valor_base INTEGER NOT NULL, taxa_plataforma INTEGER NOT NULL, taxa_mp INTEGER NOT NULL, total INTEGER NOT NULL,
     mp_payment_id TEXT, mp_preference_id TEXT, pix_qr TEXT, pix_copia TEXT, pix_expira TEXT,
     cep TEXT, rua TEXT, numero TEXT, complemento TEXT, bairro TEXT, cidade TEXT, uf TEXT, referencia TEXT,
     entrega_status TEXT NOT NULL DEFAULT 'correndo', rastreio TEXT, concluido_em TEXT,
     pago_em TEXT, periodo_inicio TEXT, periodo_fim TEXT, criado_em TEXT DEFAULT (datetime('now')),
     UNIQUE (desafio_id, atleta_id))`,
  `CREATE TABLE IF NOT EXISTS atividades (
     id INTEGER PRIMARY KEY AUTOINCREMENT, inscricao_id INTEGER NOT NULL, data TEXT NOT NULL,
     km REAL NOT NULL, origem TEXT NOT NULL DEFAULT 'manual', modalidade TEXT NOT NULL DEFAULT 'corrida', strava_id TEXT, comprovante_id INTEGER,
     status TEXT NOT NULL DEFAULT 'pendente', motivo TEXT, criado_em TEXT DEFAULT (datetime('now')),
     UNIQUE (inscricao_id, strava_id))`,
  `CREATE TABLE IF NOT EXISTS avisos (
     id INTEGER PRIMARY KEY AUTOINCREMENT, desafio_id INTEGER, titulo TEXT NOT NULL, texto TEXT NOT NULL,
     criado_em TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS strava (
     atleta_id INTEGER PRIMARY KEY, athlete_id TEXT, access_token TEXT, refresh_token TEXT, expira INTEGER,
     ultima_sync TEXT)`,
  `CREATE INDEX IF NOT EXISTS ix_insc_desafio ON inscricoes(desafio_id, status)`,
  `CREATE INDEX IF NOT EXISTS ix_ativ_insc ON atividades(inscricao_id, status)`,
];

async function migrar() {
  for (const sql of SCHEMA) await db.execute(sql);
  // bancos criados antes da coluna "papel"
  const cols = (await db.execute('PRAGMA table_info(admins)')).rows.map((r) => r.name);
  // Período individual: duração do desafio em dias e período de cada inscrição
  const colsD = (await db.execute('PRAGMA table_info(desafios)')).rows.map((r) => r.name);
  if (!colsD.includes('duracao_dias')) {
    await db.execute('ALTER TABLE desafios ADD COLUMN duracao_dias INTEGER');
    await db.execute('UPDATE desafios SET duracao_dias = CAST(julianday(data_fim) - julianday(data_inicio) + 1 AS INTEGER) WHERE duracao_dias IS NULL');
  }
  const colsI = (await db.execute('PRAGMA table_info(inscricoes)')).rows.map((r) => r.name);
  if (!colsI.includes('periodo_inicio')) {
    await db.execute('ALTER TABLE inscricoes ADD COLUMN periodo_inicio TEXT');
    await db.execute('ALTER TABLE inscricoes ADD COLUMN periodo_fim TEXT');
  }
  await db.execute(`UPDATE inscricoes SET periodo_inicio = date(pago_em, '-3 hours') WHERE status = 'pago' AND periodo_inicio IS NULL AND pago_em IS NOT NULL`);
  await db.execute(`UPDATE inscricoes SET periodo_fim = date(periodo_inicio, '+' || ((SELECT duracao_dias FROM desafios d WHERE d.id = inscricoes.desafio_id) - 1) || ' days')
    WHERE periodo_inicio IS NOT NULL AND periodo_fim IS NULL`);
  // Modalidade (corrida, ciclismo ou ambos) no desafio e em cada atividade
  const colsD2 = (await db.execute('PRAGMA table_info(desafios)')).rows.map((r) => r.name);
  if (!colsD2.includes('modalidade')) await db.execute("ALTER TABLE desafios ADD COLUMN modalidade TEXT NOT NULL DEFAULT 'corrida'");
  if (!colsD2.includes('grupo_whatsapp')) await db.execute('ALTER TABLE desafios ADD COLUMN grupo_whatsapp TEXT');
  // Taxa de serviço (%) por desafio/treino, paga pelo atleta e repassada à Impulso
  if (!colsD2.includes('taxa_servico_pct')) {
    await db.execute('ALTER TABLE desafios ADD COLUMN taxa_servico_pct REAL');
    await db.execute('UPDATE desafios SET taxa_servico_pct = ? WHERE taxa_servico_pct IS NULL', [Number(process.env.TAXA_PLATAFORMA || '5')]);
  }
  // Certificado: arte própria (opcional), altura e cor do nome
  if (!colsD2.includes('cert_arte_id')) await db.execute('ALTER TABLE desafios ADD COLUMN cert_arte_id INTEGER');
  if (!colsD2.includes('cert_y')) await db.execute('ALTER TABLE desafios ADD COLUMN cert_y REAL NOT NULL DEFAULT 53');
  if (!colsD2.includes('cert_cor')) await db.execute("ALTER TABLE desafios ADD COLUMN cert_cor TEXT NOT NULL DEFAULT '#123b1c'");
  // Parte da taxa de serviço que fica com a organizadora
  if (!colsD2.includes('taxa_org_pct')) await db.execute('ALTER TABLE desafios ADD COLUMN taxa_org_pct REAL NOT NULL DEFAULT 0');
  const colsI2 = (await db.execute('PRAGMA table_info(inscricoes)')).rows.map((r) => r.name);
  if (!colsI2.includes('taxa_org')) await db.execute('ALTER TABLE inscricoes ADD COLUMN taxa_org INTEGER NOT NULL DEFAULT 0');
  // Treinos presenciais usam a mesma tabela (categoria = 'treino')
  if (!colsD2.includes('categoria')) await db.execute("ALTER TABLE desafios ADD COLUMN categoria TEXT NOT NULL DEFAULT 'desafio'");
  for (const c of ['treino_data', 'treino_hora', 'local_nome', 'local_endereco', 'local_mapa']) {
    if (!colsD2.includes(c)) await db.execute(`ALTER TABLE desafios ADD COLUMN ${c} TEXT`);
  }
  const colsA = (await db.execute('PRAGMA table_info(atividades)')).rows.map((r) => r.name);
  if (!colsA.includes('modalidade')) await db.execute("ALTER TABLE atividades ADD COLUMN modalidade TEXT NOT NULL DEFAULT 'corrida'");
  if (!colsA.includes('detalhe')) await db.execute('ALTER TABLE atividades ADD COLUMN detalhe TEXT');
  // km agora é validado automaticamente
  await db.execute("UPDATE atividades SET status = 'aprovado' WHERE status = 'pendente'");
  // Login simples (inscrição em lote) e cadastro a completar no primeiro acesso
  const colsAt = (await db.execute('PRAGMA table_info(atletas)')).rows.map((r) => r.name);
  if (!colsAt.includes('login')) await db.execute('ALTER TABLE atletas ADD COLUMN login TEXT');
  if (!colsAt.includes('completar')) await db.execute('ALTER TABLE atletas ADD COLUMN completar INTEGER NOT NULL DEFAULT 0');
  await db.execute('CREATE UNIQUE INDEX IF NOT EXISTS ux_atletas_login ON atletas(login)');
  if (!cols.includes('papel')) await db.execute("ALTER TABLE admins ADD COLUMN papel TEXT NOT NULL DEFAULT 'admin'");
}

async function q(sql, args = []) {
  const r = await db.execute({ sql, args });
  return r.rows.map((row) => ({ ...row }));
}
async function one(sql, args = []) {
  const rows = await q(sql, args);
  return rows[0] || null;
}
async function run(sql, args = []) {
  const r = await db.execute({ sql, args });
  return { lastId: r.lastInsertRowid != null ? Number(r.lastInsertRowid) : null, changes: r.rowsAffected };
}

async function getConfig(chave, padrao = null) {
  const r = await one('SELECT valor FROM config WHERE chave = ?', [chave]);
  return r ? r.valor : padrao;
}
async function setConfig(chave, valor) {
  await run('INSERT INTO config (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor', [chave, valor == null ? null : String(valor)]);
}

module.exports = { db, migrar, q, one, run, getConfig, setConfig };
