// Comportamentos da plataforma (sem dependências)
(function () {
  // Máscaras simples
  const mascaras = {
    cpf: (v) => v.replace(/\D/g, '').slice(0, 11).replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2'),
    fone: (v) => { const d = v.replace(/\D/g, '').slice(0, 11); return d.length > 10 ? d.replace(/(\d{2})(\d{5})(\d{0,4})/, '($1) $2-$3') : d.replace(/(\d{2})(\d{4})(\d{0,4})/, '($1) $2-$3').replace(/[-\s(]+$/, ''); },
    cep: (v) => v.replace(/\D/g, '').slice(0, 8).replace(/(\d{5})(\d)/, '$1-$2'),
  };
  document.querySelectorAll('[data-mask]').forEach((el) => el.addEventListener('input', () => { el.value = mascaras[el.dataset.mask](el.value); }));

  // CEP: completa o endereço automaticamente (ViaCEP)
  document.querySelectorAll('[data-cep]').forEach((cep) => {
    const f = cep.form;
    const preencher = async () => {
      const d = cep.value.replace(/\D/g, '');
      if (d.length !== 8) return;
      const aviso = f.querySelector('[data-cep-aviso]');
      try {
        if (aviso) aviso.textContent = 'Buscando endereço…';
        const r = await fetch(`https://viacep.com.br/ws/${d}/json/`);
        const j = await r.json();
        if (j.erro) throw new Error();
        f.rua.value = j.logradouro || f.rua.value;
        f.bairro.value = j.bairro || f.bairro.value;
        f.cidade.value = j.localidade || f.cidade.value;
        f.uf.value = j.uf || f.uf.value;
        if (aviso) aviso.textContent = 'Endereço encontrado. Confira e informe o número.';
        if (window.mostrarFrete) window.mostrarFrete(j.uf, j.localidade, f.querySelector('[data-frete-endereco]'));
        f.numero.focus();
      } catch (_) { if (aviso) aviso.textContent = 'Não encontramos esse CEP. Preencha o endereço manualmente.'; }
    };
    cep.addEventListener('input', preencher);
  });

  // Frete da medalha: estimativa pela tabela da Cactus (região do CEP)
  let FRETE = null;
  try { FRETE = JSON.parse(document.getElementById('frete-tabela').textContent); } catch (_) { FRETE = null; }
  const brl = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const NOMES = { mesmo_estado: 'mesmo estado', nordeste: 'Nordeste', norte: 'Norte', centro_oeste: 'Centro-Oeste', sudeste: 'Sudeste', sul: 'Sul' };
  window.mostrarFrete = (uf, cidade, alvo) => {
    if (!alvo || !FRETE) return;
    uf = String(uf || '').toUpperCase();
    const chave = uf === FRETE.origem && FRETE.faixas.mesmo_estado.valor != null ? 'mesmo_estado' : FRETE.regioes[uf];
    const fx = chave && FRETE.faixas[chave];
    const onde = `${cidade ? cidade + '/' : ''}${uf}`;
    if (!fx || fx.valor == null) { alvo.innerHTML = `<b>Frete para ${onde}:</b> a combinar com a Cactus.`; alvo.hidden = false; return; }
    alvo.innerHTML = `<b>Frete para ${onde}: ${fx.valor === 0 ? 'grátis' : brl(fx.valor)}</b>${fx.prazo ? ` · prazo ${fx.prazo}` : ''}<br><span class="dica" style="margin:0">Pago à parte, não incluso na inscrição.</span>`;
    alvo.hidden = false;
  };
  document.querySelectorAll('[data-frete-calc]').forEach((box) => {
    const inp = box.querySelector('[data-frete-cep]'), res = box.querySelector('[data-frete-res]');
    const calc = async () => {
      const d = inp.value.replace(/\D/g, '');
      if (d.length !== 8) { res.textContent = 'Digite um CEP com 8 números.'; return; }
      res.textContent = 'Calculando…';
      try {
        const j = await (await fetch(`https://viacep.com.br/ws/${d}/json/`)).json();
        if (j.erro) throw new Error();
        window.mostrarFrete(j.uf, j.localidade, res);
      } catch (_) { res.textContent = 'Não encontramos esse CEP. Confira e tente de novo.'; }
    };
    box.querySelector('[data-frete-btn]').addEventListener('click', calc);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); calc(); } });
    inp.addEventListener('input', () => { if (inp.value.replace(/\D/g, '').length === 8) calc(); });
  });

  // Imagens: reduz no celular antes de enviar (comprovantes, capas, medalhas)
  document.querySelectorAll('input[type=file][data-destino]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const file = inp.files[0];
      const destino = document.getElementById(inp.dataset.destino);
      const previa = inp.dataset.previa && document.getElementById(inp.dataset.previa);
      if (!file) { destino.value = ''; return; }
      const max = Number(inp.dataset.max || 1400);
      const img = new Image();
      img.onload = () => {
        const s = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        destino.value = c.toDataURL('image/jpeg', 0.82);
        if (previa) { previa.src = destino.value; previa.hidden = false; }
        destino.dispatchEvent(new Event('change'));
        URL.revokeObjectURL(img.src);
      };
      img.onerror = () => alert('Não foi possível ler essa imagem. Tente um print em JPG ou PNG.');
      img.src = URL.createObjectURL(file);
    });
  });

  // Seleção de forma de pagamento atualiza o total do botão
  document.querySelectorAll('input[name=metodo][data-total]').forEach((r) => r.addEventListener('change', () => {
    const alvo = document.querySelector('[data-total-botao]');
    if (alvo && r.checked) alvo.textContent = r.dataset.total;
  }));

  // Copiar código PIX
  document.querySelectorAll('[data-copiar]').forEach((b) => b.addEventListener('click', async () => {
    const campo = document.getElementById(b.dataset.copiar);
    try { await navigator.clipboard.writeText(campo.value); } catch (_) { campo.select(); document.execCommand('copy'); }
    const t = b.textContent; b.textContent = 'Copiado!'; setTimeout(() => { b.textContent = t; }, 1800);
  }));

  // Acompanha o pagamento e libera a inscrição na hora
  const pol = document.querySelector('[data-polling]');
  if (pol) {
    const url = pol.dataset.polling, destino = pol.dataset.destino;
    const tick = async () => {
      try {
        const j = await (await fetch(url, { cache: 'no-store' })).json();
        if (j.status === 'pago') { window.location.href = destino; return; }
      } catch (_) { /* tenta de novo */ }
      setTimeout(tick, 4000);
    };
    setTimeout(tick, 3000);
  }

  // Confirmação de ações destrutivas
  document.querySelectorAll('form[data-confirmar]').forEach((f) => f.addEventListener('submit', (e) => { if (!confirm(f.dataset.confirmar)) e.preventDefault(); }));

  // Abrir comprovante grande
  document.querySelectorAll('img[data-ampliar]').forEach((im) => im.addEventListener('click', () => window.open(im.src, '_blank')));
})();
