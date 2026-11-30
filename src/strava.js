// Integração opcional com o Strava: o atleta conecta a conta e as corridas
// dentro do período do desafio entram sozinhas (já aprovadas).
// Só aparece se STRAVA_CLIENT_ID e STRAVA_CLIENT_SECRET estiverem configurados.
const { one, run } = require('./db');

const ID = () => process.env.STRAVA_CLIENT_ID;
const SECRET = () => process.env.STRAVA_CLIENT_SECRET;
const BASE_URL = () => (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const disponivel = () => Boolean(ID() && SECRET());
const TIPOS = {
  corrida: new Set(['Run', 'TrailRun', 'VirtualRun', 'Walk']),
  ciclismo: new Set(['Ride', 'VirtualRide', 'EBikeRide', 'GravelRide', 'MountainBikeRide', 'EMountainBikeRide', 'Velomobile', 'Handcycle']),
};
function modalidadeDe(tipo, desafio) {
  const m = (desafio && desafio.modalidade) || 'corrida';
  if ((m === 'corrida' || m === 'ambos') && TIPOS.corrida.has(tipo)) return 'corrida';
  if ((m === 'ciclismo' || m === 'ambos') && TIPOS.ciclismo.has(tipo)) return 'ciclismo';
  return null;
}

function urlConectar(state) {
  const p = new URLSearchParams({ client_id: ID(), redirect_uri: `${BASE_URL()}/strava/retorno`, response_type: 'code', approval_prompt: 'auto', scope: 'activity:read', state });
  return `https://www.strava.com/oauth/authorize?${p}`;
}

async function trocarCodigo(atletaId, code) {
  const r = await fetch('https://www.strava.com/oauth/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: ID(), client_secret: SECRET(), code, grant_type: 'authorization_code' }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Não foi possível conectar ao Strava');
  await run(`INSERT INTO strava (atleta_id, athlete_id, access_token, refresh_token, expira) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(atleta_id) DO UPDATE SET athlete_id = excluded.athlete_id, access_token = excluded.access_token, refresh_token = excluded.refresh_token, expira = excluded.expira`,
  [atletaId, String(j.athlete && j.athlete.id), j.access_token, j.refresh_token, j.expires_at]);
}

async function token(atletaId) {
  const s = await one('SELECT * FROM strava WHERE atleta_id = ?', [atletaId]);
  if (!s) return null;
  if (Number(s.expira) - 120 > Date.now() / 1000) return s.access_token;
  const r = await fetch('https://www.strava.com/oauth/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: ID(), client_secret: SECRET(), grant_type: 'refresh_token', refresh_token: s.refresh_token }),
  });
  if (!r.ok) return null;
  const j = await r.json();
  await run('UPDATE strava SET access_token = ?, refresh_token = ?, expira = ? WHERE atleta_id = ?', [j.access_token, j.refresh_token, j.expires_at, atletaId]);
  return j.access_token;
}

// Importa as corridas do período do atleta para a inscrição. Devolve quantas entraram.
async function sincronizar(atletaId, insc, desafio) {
  const t = await token(atletaId);
  if (!t) throw new Error('Conecte o Strava novamente');
  const after = Math.floor(new Date((insc.periodo_inicio || desafio.data_inicio) + 'T00:00:00-03:00').getTime() / 1000);
  const before = Math.floor(new Date((insc.periodo_fim || desafio.data_fim) + 'T23:59:59-03:00').getTime() / 1000);
  let pagina = 1, novas = 0;
  while (pagina <= 5) {
    const r = await fetch(`https://www.strava.com/api/v3/athlete/activities?after=${after}&before=${before}&per_page=100&page=${pagina}`, { headers: { Authorization: `Bearer ${t}` } });
    if (!r.ok) throw new Error('Falha ao ler atividades do Strava');
    const lista = await r.json();
    for (const a of lista) {
      const mod = modalidadeDe(a.sport_type || a.type, desafio);
      if (!mod || a.manual) continue;
      const kmv = Math.round((a.distance / 1000) * 100) / 100;
      if (kmv < 0.5) continue;
      const res = await run(`INSERT OR IGNORE INTO atividades (inscricao_id, data, km, origem, modalidade, strava_id, status) VALUES (?, ?, ?, 'strava', ?, ?, 'aprovado')`,
        [insc.id, String(a.start_date_local).slice(0, 10), kmv, mod, String(a.id)]);
      novas += res.changes;
    }
    if (lista.length < 100) break;
    pagina += 1;
  }
  await run("UPDATE strava SET ultima_sync = datetime('now') WHERE atleta_id = ?", [atletaId]);
  return novas;
}

async function desconectar(atletaId) { await run('DELETE FROM strava WHERE atleta_id = ?', [atletaId]); }
async function conectado(atletaId) { return Boolean(await one('SELECT 1 AS ok FROM strava WHERE atleta_id = ?', [atletaId])); }

module.exports = { disponivel, urlConectar, trocarCodigo, sincronizar, desconectar, conectado };
