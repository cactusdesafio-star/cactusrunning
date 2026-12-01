// Leitura de arquivos de atividade (GPX, TCX, FIT e ZIP do Garmin) direto no navegador.
// Extrai data, distância, duração e tipo; o atleta confere e envia tudo de uma vez.
(function () {
  const form = document.querySelector('[data-arquivos-form]');
  if (!form) return;
  const input = form.querySelector('[data-arquivos-input]');
  const lista = form.querySelector('[data-arquivos-lista]');
  const campo = form.querySelector('[name=atividades]');
  const botao = form.querySelector('[data-arquivos-enviar]');
  const zona = form.querySelector('[data-arquivos-zona]');
  const MOD = form.dataset.modalidade; // corrida | ciclismo | ambos
  const INI = form.dataset.inicio, FIM = form.dataset.fim;
  let itens = [];

  const pad = (n) => String(n).padStart(2, '0');
  const dataLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const dataBR = (iso) => iso.split('-').reverse().join('/');
  const kmBR = (k) => k.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const durTxt = (s) => { if (!s) return ''; const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = Math.round(s % 60); return h ? `${h}h${pad(m)}` : `${m}min${pad(ss)}`; };
  const ritmo = (km, s) => { if (!km || !s) return ''; const p = s / km; return `${Math.floor(p / 60)}:${pad(Math.round(p % 60))}/km`; };

  function tipoDe(txt) {
    const t = String(txt || '').toLowerCase().trim();
    if (!t) return null;
    if (/(bik|cycl|ride|ciclis|pedal|bicic|mountain|^1$|^2$)/.test(t)) return 'ciclismo';
    if (/(run|corri|walk|caminh|hik|trilha|trail|^9$|^11$)/.test(t)) return 'corrida';
    return null;
  }
  function haversine(a, b) {
    const R = 6371000, r = Math.PI / 180;
    const dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }

  // ---------- GPX ----------
  function lerGPX(texto) {
    const doc = new DOMParser().parseFromString(texto, 'application/xml');
    const trks = [...doc.getElementsByTagName('trk')];
    const out = [];
    (trks.length ? trks : [doc]).forEach((trk) => {
      const pts = [...trk.getElementsByTagName('trkpt')];
      if (pts.length < 2) return;
      let dist = 0, prev = null, t0 = null, t1 = null;
      pts.forEach((p) => {
        const c = [Number(p.getAttribute('lat')), Number(p.getAttribute('lon'))];
        const te = p.getElementsByTagName('time')[0];
        const t = te ? new Date(te.textContent) : null;
        if (t && !isNaN(t)) { if (!t0) t0 = t; t1 = t; }
        if (prev && isFinite(c[0]) && isFinite(c[1])) dist += haversine(prev, c);
        prev = c;
      });
      const meta = doc.querySelector('metadata > time');
      const inicio = t0 || (meta ? new Date(meta.textContent) : null);
      const tp = trk.getElementsByTagName ? trk.getElementsByTagName('type')[0] : null;
      out.push({ inicio, metros: dist, segundos: t0 && t1 ? (t1 - t0) / 1000 : 0, tipo: tipoDe(tp && tp.textContent) });
    });
    return out;
  }

  // ---------- TCX ----------
  function lerTCX(texto) {
    const doc = new DOMParser().parseFromString(texto, 'application/xml');
    return [...doc.getElementsByTagName('Activity')].map((a) => {
      let metros = 0, seg = 0;
      [...a.getElementsByTagName('Lap')].forEach((l) => {
        const d = [...l.children].find((c) => c.localName === 'DistanceMeters');
        const t = [...l.children].find((c) => c.localName === 'TotalTimeSeconds');
        metros += d ? Number(d.textContent) || 0 : 0; seg += t ? Number(t.textContent) || 0 : 0;
      });
      if (!metros) { // sem voltas: usa o último ponto
        const ds = a.getElementsByTagName('DistanceMeters');
        if (ds.length) metros = Number(ds[ds.length - 1].textContent) || 0;
      }
      const id = a.getElementsByTagName('Id')[0];
      const lap = a.getElementsByTagName('Lap')[0];
      const inicio = new Date((id && id.textContent) || (lap && lap.getAttribute('StartTime')) || '');
      return { inicio: isNaN(inicio) ? null : inicio, metros, segundos: seg, tipo: tipoDe(a.getAttribute('Sport')) };
    });
  }

  // ---------- FIT (Garmin, Coros, Polar, Suunto, Wahoo...) ----------
  const FIT_EPOCA = 631065600;
  function lerFIT(buf) {
    const v = new DataView(buf);
    const hs = v.getUint8(0);
    if (String.fromCharCode(v.getUint8(8), v.getUint8(9), v.getUint8(10), v.getUint8(11)) !== '.FIT') throw new Error('Arquivo FIT inválido');
    const fim = Math.min(buf.byteLength, hs + v.getUint32(4, true));
    const defs = {}, sessoes = [];
    let p = hs, ultDist = 0, primTs = null, ultTs = null, esporte = null, ultimoTs = 0;
    const ler = (off, tam, le, base) => {
      const b = base & 0x1f;
      if (tam === 1) { const x = v.getUint8(off); return x === 0xff ? null : x; }
      if (tam === 2) { const x = v.getUint16(off, le); return x === 0xffff ? null : x; }
      if (tam === 4) { const x = (b === 0x05 || base === 0x85) ? v.getInt32(off, le) : v.getUint32(off, le); return x === 0xffffffff || x === 0x7fffffff ? null : x; }
      return null;
    };
    while (p < fim) {
      const h = v.getUint8(p++);
      let local, ehDef = false, dev = false, tsComp = null;
      if (h & 0x80) { local = (h >> 5) & 3; tsComp = h & 0x1f; }
      else { local = h & 0x0f; ehDef = !!(h & 0x40); dev = !!(h & 0x20); }
      if (ehDef) {
        const le = v.getUint8(p + 1) === 0; const glob = v.getUint16(p + 2, le); const n = v.getUint8(p + 4); p += 5;
        const campos = [];
        for (let i = 0; i < n; i++) { campos.push({ num: v.getUint8(p), tam: v.getUint8(p + 1), base: v.getUint8(p + 2) }); p += 3; }
        let devTam = 0;
        if (dev) { const nd = v.getUint8(p++); for (let i = 0; i < nd; i++) { devTam += v.getUint8(p + 1); p += 3; } }
        defs[local] = { glob, le, campos, devTam };
        continue;
      }
      const d = defs[local];
      if (!d) throw new Error('Arquivo FIT corrompido');
      const r = {};
      d.campos.forEach((c) => { r[c.num] = ler(p, c.tam, d.le, c.base); p += c.tam; });
      p += d.devTam;
      if (r[253] != null) ultimoTs = r[253];
      else if (tsComp != null && ultimoTs) { let t = (ultimoTs & ~0x1f) + tsComp; if (t < ultimoTs) t += 0x20; ultimoTs = t; r[253] = t; }
      if (d.glob === 20) { // record
        if (r[5] != null) ultDist = r[5] / 100;
        if (r[253] != null) { if (primTs == null) primTs = r[253]; ultTs = r[253]; }
      } else if (d.glob === 12 && r[0] != null) esporte = r[0]; // sport
      else if (d.glob === 18) { // session
        sessoes.push({
          inicio: r[2] != null ? new Date((r[2] + FIT_EPOCA) * 1000) : null,
          metros: r[9] != null ? r[9] / 100 : 0,
          segundos: r[8] != null ? r[8] / 1000 : (r[7] != null ? r[7] / 1000 : 0),
          tipo: r[5] === 2 ? 'ciclismo' : [1, 11, 17].includes(r[5]) ? 'corrida' : null,
        });
      }
    }
    if (sessoes.length) return sessoes.filter((s) => s.metros > 0);
    if (ultDist > 0) return [{ inicio: primTs != null ? new Date((primTs + FIT_EPOCA) * 1000) : null, metros: ultDist, segundos: ultTs - primTs, tipo: esporte === 2 ? 'ciclismo' : [1, 11, 17].includes(esporte) ? 'corrida' : null }];
    return [];
  }

  // ---------- ZIP (exportação original do Garmin Connect) ----------
  async function abrirZip(buf) {
    const v = new DataView(buf), u8 = new Uint8Array(buf);
    let e = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) if (v.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('ZIP inválido');
    const n = v.getUint16(e + 10, true); let p = v.getUint32(e + 16, true);
    const arquivos = [];
    for (let k = 0; k < n; k++) {
      const metodo = v.getUint16(p + 10, true), tam = v.getUint32(p + 20, true);
      const ln = v.getUint16(p + 28, true), lx = v.getUint16(p + 30, true), lc = v.getUint16(p + 32, true), off = v.getUint32(p + 42, true);
      const nome = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + ln));
      p += 46 + ln + lx + lc;
      if (!/\.(fit|gpx|tcx)$/i.test(nome)) continue;
      const ini = off + 30 + v.getUint16(off + 26, true) + v.getUint16(off + 28, true);
      const bruto = u8.slice(ini, ini + tam);
      let dados;
      if (metodo === 0) dados = bruto.buffer;
      else if (metodo === 8 && 'DecompressionStream' in window) dados = await new Response(new Blob([bruto]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
      else throw new Error('Não consegui abrir este ZIP. Extraia o arquivo e envie o .fit');
      arquivos.push({ nome, dados });
    }
    return arquivos;
  }

  async function lerArquivo(nome, buf) {
    const ext = (nome.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
    if (ext === 'zip') {
      const dentro = await abrirZip(buf); let r = [];
      for (const a of dentro) r = r.concat(await lerArquivo(a.nome, a.dados));
      return r;
    }
    let res;
    if (ext === 'fit') res = lerFIT(buf);
    else if (ext === 'gpx') res = lerGPX(new TextDecoder().decode(buf));
    else if (ext === 'tcx') res = lerTCX(new TextDecoder().decode(buf).trim());
    else throw new Error('Formato não aceito. Use .gpx, .tcx, .fit ou .zip');
    return res.map((x) => ({ ...x, nome }));
  }

  function validar(it) {
    it.erro = '';
    if (!it.inicio || isNaN(it.inicio)) { it.erro = 'Sem data no arquivo'; return; }
    it.data = dataLocal(it.inicio);
    it.km = Math.round(it.metros / 10) / 100;
    if (MOD !== 'ambos') {
      if (it.tipo && it.tipo !== MOD) { it.erro = MOD === 'corrida' ? 'É um pedal; este desafio é de corrida' : 'É uma corrida; este desafio é de ciclismo'; return; }
      it.modalidade = MOD;
    } else it.modalidade = it.modalidade || it.tipo || 'corrida';
    if (it.data < INI || it.data > FIM) { it.erro = `Fora do seu período (${dataBR(INI)} a ${dataBR(FIM)})`; return; }
    if (it.data > dataLocal(new Date())) { it.erro = 'Data no futuro'; return; }
    const max = it.modalidade === 'ciclismo' ? 400 : 100;
    if (!(it.km >= 0.5 && it.km <= max)) { it.erro = `Distância fora do limite (0,5 a ${max} km)`; return; }
    const vel = it.segundos > 0 ? it.km / (it.segundos / 3600) : 0;
    if (vel && it.modalidade === 'corrida' && vel > 25) { it.erro = 'Velocidade alta demais para corrida'; return; }
    if (vel && it.modalidade === 'ciclismo' && vel > 60) { it.erro = 'Velocidade alta demais para pedal'; return; }
  }

  function desenhar() {
    const validos = itens.filter((i) => !i.erro);
    lista.innerHTML = '';
    lista.hidden = !itens.length;
    itens.forEach((it, idx) => {
      const li = document.createElement('div');
      li.className = 'arq-item' + (it.erro ? ' arq-erro' : '');
      const sel = MOD === 'ambos' && !it.erro && it.data
        ? `<select data-idx="${idx}" aria-label="Tipo da atividade"><option value="corrida"${it.modalidade === 'corrida' ? ' selected' : ''}>Corrida</option><option value="ciclismo"${it.modalidade === 'ciclismo' ? ' selected' : ''}>Ciclismo</option></select>` : '';
      li.innerHTML = `<div><b>${it.km != null && it.data ? kmBR(it.km) + ' km' : '—'}</b> <span class="dica">${it.data ? dataBR(it.data) : ''}${it.segundos ? ' · ' + durTxt(it.segundos) : ''}${it.modalidade === 'corrida' && it.km && it.segundos ? ' · ' + ritmo(it.km, it.segundos) : ''}</span>
        <div class="dica arq-nome"></div>${it.erro ? `<div class="arq-msg">${it.erro}</div>` : ''}</div>
        <div class="arq-acoes">${sel}<button type="button" class="arq-tirar" data-tirar="${idx}" aria-label="Tirar da lista">✕</button></div>`;
      li.querySelector('.arq-nome').textContent = it.nome;
      lista.appendChild(li);
    });
    lista.querySelectorAll('[data-tirar]').forEach((b) => b.addEventListener('click', () => { itens.splice(Number(b.dataset.tirar), 1); desenhar(); }));
    lista.querySelectorAll('select[data-idx]').forEach((s) => s.addEventListener('change', () => { const it = itens[Number(s.dataset.idx)]; it.modalidade = s.value; validar(it); desenhar(); }));
    campo.value = JSON.stringify(validos.map((i) => ({
      data: i.data, km: i.km, modalidade: i.modalidade, segundos: Math.round(i.segundos || 0),
      inicio: i.inicio.toISOString(), nome: String(i.nome).slice(0, 80),
    })));
    botao.disabled = !validos.length;
    const total = validos.reduce((s, i) => s + i.km, 0);
    botao.textContent = validos.length ? `Enviar ${validos.length} atividade${validos.length > 1 ? 's' : ''} · ${kmBR(total)} km` : 'Escolha os arquivos';
  }

  async function adicionar(files) {
    botao.disabled = true; botao.textContent = 'Lendo arquivos…';
    for (const f of files) {
      try {
        if (f.size > 40e6) throw new Error('Arquivo muito grande');
        const r = await lerArquivo(f.name, await f.arrayBuffer());
        if (!r.length) itens.push({ nome: f.name, erro: 'Não achei distância neste arquivo' });
        r.forEach((x) => {
          const chave = x.inicio && !isNaN(x.inicio) ? x.inicio.toISOString() : Math.random();
          if (itens.some((i) => i.inicio && !isNaN(i.inicio) && i.inicio.toISOString() === chave)) return; // repetido
          validar(x); itens.push(x);
        });
      } catch (e) { itens.push({ nome: f.name, erro: e.message || 'Não consegui ler este arquivo' }); }
    }
    desenhar();
  }

  input.addEventListener('change', () => { adicionar([...input.files]); input.value = ''; });
  if (zona) {
    ['dragenter', 'dragover'].forEach((ev) => zona.addEventListener(ev, (e) => { e.preventDefault(); zona.classList.add('sobre'); }));
    ['dragleave', 'drop'].forEach((ev) => zona.addEventListener(ev, (e) => { e.preventDefault(); zona.classList.remove('sobre'); }));
    zona.addEventListener('drop', (e) => adicionar([...e.dataTransfer.files]));
  }
  form.addEventListener('submit', (e) => { if (botao.disabled) e.preventDefault(); else { botao.disabled = true; botao.textContent = 'Enviando…'; } });
  desenhar();
})();
