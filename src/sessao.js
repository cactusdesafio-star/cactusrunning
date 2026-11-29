// Sessões guardadas no banco: ninguém é deslogado quando o Render reinicia ou dorme.
const session = require('express-session');
const { run, one } = require('./db');

class TursoStore extends session.Store {
  get(sid, cb) {
    one('SELECT dados, expira FROM sessoes WHERE sid = ?', [sid])
      .then((r) => cb(null, r && r.expira > Date.now() ? JSON.parse(r.dados) : null))
      .catch(cb);
  }
  set(sid, sess, cb) {
    const expira = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 30 * 864e5;
    run('INSERT INTO sessoes (sid, dados, expira) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET dados = excluded.dados, expira = excluded.expira', [sid, JSON.stringify(sess), expira])
      .then(() => cb && cb()).catch((e) => cb && cb(e));
  }
  destroy(sid, cb) {
    run('DELETE FROM sessoes WHERE sid = ?', [sid]).then(() => cb && cb()).catch((e) => cb && cb(e));
  }
  touch(sid, sess, cb) { this.set(sid, sess, cb); }
}

async function limparExpiradas() {
  await run('DELETE FROM sessoes WHERE expira < ?', [Date.now()]);
}

module.exports = { TursoStore, limparExpiradas };
