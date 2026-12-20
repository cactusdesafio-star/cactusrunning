// Desenha o certificado num <canvas>.
// cfg: { nome, titulo, tipo ('desafio'|'treino'), detalhe, data, arte, y (0-1), cor, medalha, logo }
(function () {
  const carregar = (src) => new Promise((ok) => {
    if (!src) return ok(null);
    const img = new Image();
    img.onload = () => ok(img); img.onerror = () => ok(null);
    img.src = src;
  });
  const SERIF = '"Playfair Display", Georgia, "Times New Roman", serif';
  const SANS = 'Archivo, Inter, Arial, sans-serif';

  function quebrar(ctx, texto, larg) {
    const palavras = String(texto).split(/\s+/); const linhas = []; let l = '';
    for (const p of palavras) {
      const t = l ? l + ' ' + p : p;
      if (ctx.measureText(t).width > larg && l) { linhas.push(l); l = p; } else l = t;
    }
    if (l) linhas.push(l);
    return linhas;
  }
  function nomeAjustado(ctx, nome, larg, base, peso) {
    let tam = base;
    do { ctx.font = `italic ${peso} ${tam}px ${SERIF}`; tam -= 2; } while (ctx.measureText(nome).width > larg && tam > 18);
  }

  async function fontes() {
    if (!document.fonts || !document.fonts.load) return;
    try {
      await Promise.all([
        document.fonts.load(`italic 700 40px "Playfair Display"`), document.fonts.load(`italic 400 40px "Playfair Display"`),
        document.fonts.load(`900 40px Archivo`), document.fonts.load(`italic 900 40px Archivo`), document.fonts.load(`700 40px Archivo`),
      ]);
    } catch (_) { /* usa a fonte reserva */ }
  }

  // Arte própria enviada pela Cactus: só escreve o nome na linha.
  function comArte(cv, ctx, arte, cfg) {
    cv.width = arte.naturalWidth; cv.height = arte.naturalHeight;
    const W = cv.width, H = cv.height;
    ctx.drawImage(arte, 0, 0, W, H);
    const nome = cfg.nome || '';
    nomeAjustado(ctx, nome, W * 0.8, Math.round(W * 0.068), 700);
    ctx.fillStyle = cfg.cor || '#123b1c'; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.fillText(nome, W / 2, H * (cfg.y || 0.5));
  }

  // Modelo padrão da Cactus (quando não há arte própria).
  async function padrao(cv, ctx, cfg) {
    const W = 1080, H = 1920; cv.width = W; cv.height = H;
    const VERDE = '#0f4a22', VERDE2 = '#1f8a2e', AMARELO = '#f6c90e', OURO = '#b8862b';
    const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#fffdf6'); g.addColorStop(1, '#fbf3df');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    // faixas verde e amarela nos cantos
    const faixa = (pts, cor) => { ctx.beginPath(); ctx.moveTo(pts[0], pts[1]); ctx.bezierCurveTo(pts[2], pts[3], pts[4], pts[5], pts[6], pts[7]); ctx.lineTo(pts[8], pts[9]); ctx.closePath(); ctx.fillStyle = cor; ctx.fill(); };
    faixa([0, 0, 260, 0, 120, 160, 0, 420, 0, 0], VERDE2);
    faixa([0, 0, 200, 0, 60, 120, 0, 300, 0, 0], AMARELO);
    faixa([W, H, W - 300, H, W - 120, H - 200, W, H - 480, W, H], VERDE2);
    faixa([W, H, W - 220, H, W - 60, H - 140, W, H - 330, W, H], AMARELO);
    ctx.strokeStyle = OURO; ctx.lineWidth = 4; ctx.strokeRect(46, 46, W - 92, H - 92);
    ctx.textAlign = 'center';

    const [logo, medalha] = await Promise.all([carregar(cfg.logo), carregar(cfg.medalha)]);
    let y = 90;
    if (logo) { const lh = 150, lw = logo.naturalWidth * lh / logo.naturalHeight; ctx.drawImage(logo, (W - lw) / 2, y, lw, lh); y += lh + 20; } else y += 40;
    ctx.fillStyle = VERDE; ctx.font = `900 132px ${SANS}`; ctx.fillText('CERTIFICADO', W / 2, y + 110); y += 175;
    ctx.fillStyle = OURO; ctx.font = `700 46px ${SERIF}`; ctx.fillText('DE PARTICIPAÇÃO', W / 2, y);
    ctx.fillRect(130, y - 16, 150, 3); ctx.fillRect(W - 280, y - 16, 150, 3);
    y += 110;

    // título do desafio/treino
    ctx.font = `italic 900 88px ${SANS}`;
    const linhasT = quebrar(ctx, String(cfg.titulo || '').toUpperCase(), W - 220).slice(0, 3);
    linhasT.forEach((l, k) => { ctx.fillStyle = k % 2 ? '#d62b2b' : VERDE; ctx.fillText(l, W / 2, y + k * 96); });
    y += (linhasT.length - 1) * 96 + 34;
    ctx.fillStyle = AMARELO; ctx.fillRect(W / 2 - 220, y, 440, 10); y += 50;
    if (cfg.detalhe) { ctx.fillStyle = VERDE; ctx.font = `700 34px ${SANS}`; ctx.fillText(cfg.detalhe.toUpperCase().split('').join(String.fromCharCode(8202)), W / 2, y); y += 40; }

    if (medalha) {
      const r = 135; y += 10;
      ctx.save(); ctx.beginPath(); ctx.arc(W / 2, y + r, r, 0, Math.PI * 2); ctx.clip();
      const s = Math.max((2 * r) / medalha.naturalWidth, (2 * r) / medalha.naturalHeight);
      ctx.drawImage(medalha, W / 2 - medalha.naturalWidth * s / 2, y + r - medalha.naturalHeight * s / 2, medalha.naturalWidth * s, medalha.naturalHeight * s);
      ctx.restore(); ctx.beginPath(); ctx.arc(W / 2, y + r, r, 0, Math.PI * 2); ctx.strokeStyle = OURO; ctx.lineWidth = 8; ctx.stroke();
      y += 2 * r + 10;
    } else y += 10;

    ctx.fillStyle = '#222'; ctx.font = `italic 400 40px ${SERIF}`;
    ctx.fillText('A Cactus Running – Assessoria em Eventos', W / 2, y + 30);
    ctx.fillText('confere este certificado a', W / 2, y + 82); y += 180;
    // nome do inscrito
    nomeAjustado(ctx, cfg.nome || '', W - 200, 76, 700);
    ctx.fillStyle = VERDE; ctx.fillText(cfg.nome || '', W / 2, y);
    ctx.fillStyle = '#222'; ctx.fillRect(100, y + 22, W - 200, 3); y += 85;

    ctx.font = `italic 400 40px ${SERIF}`; ctx.fillStyle = '#222';
    const frase = cfg.tipo === 'treino'
      ? `por concluir com maestria o treino ${cfg.titulo}, demonstrando compromisso com a saúde, o movimento e a qualidade de vida.`
      : `por concluir com maestria o desafio ${cfg.titulo}${cfg.km ? `, percorrendo ${cfg.km} km` : ''}, demonstrando compromisso com a saúde, o movimento e a qualidade de vida.`;
    quebrar(ctx, frase, W - 220).forEach((l, k) => ctx.fillText(l, W / 2, y + k * 54));
    y += quebrar(ctx, frase, W - 220).length * 54 + 50;

    // NOSSA GRATIDÃO
    ctx.save(); ctx.translate(W / 2, y); ctx.rotate(-0.04);
    ctx.fillStyle = VERDE; ctx.fillRect(-300, -62, 600, 92);
    ctx.fillStyle = AMARELO; ctx.font = `italic 900 64px ${SANS}`; ctx.fillText('NOSSA GRATIDÃO', 0, 6);
    ctx.fillStyle = '#222'; ctx.font = `italic 700 38px ${SERIF}`; ctx.fillText('por fazer parte desse movimento!', 0, 84);
    ctx.restore(); y += 150;

    if (cfg.data) { ctx.fillStyle = '#555'; ctx.font = `500 30px ${SANS}`; ctx.fillText(cfg.data, W / 2, Math.min(y, H - 190)); }
    ctx.fillStyle = VERDE; ctx.font = `italic 700 58px ${SERIF}`; ctx.fillText('Cactus Running', W / 2, H - 120);
    ctx.fillStyle = '#333'; ctx.font = `700 24px ${SANS}`; ctx.fillText('ASSESSORIA EM EVENTOS', W / 2, H - 80);
  }

  window.desenharCertificado = async function (cv, cfg) {
    const ctx = cv.getContext('2d');
    await fontes();
    const arte = await carregar(cfg.arte);
    if (arte) comArte(cv, ctx, arte, cfg); else await padrao(cv, ctx, cfg);
  };
})();
