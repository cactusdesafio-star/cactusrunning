# Cactus Running — Plataforma de Desafios Virtuais

Feita pela **Impulso Esportivo**. Node.js + Express + EJS + Turso + Mercado Pago, pronta para o Render.

## O que tem

**Site (atleta)**
- Página inicial com todos os desafios (inscrições abertas, em andamento, em breve, encerrados)
- Página de cada desafio com abas: Visão geral, Meus km, Entrega, Regulamento, Medalha, Ranking, Avisos
- Inscrição com conta (CPF/e-mail + senha) e **endereço de entrega obrigatório** (CEP preenche sozinho)
- Pagamento **PIX** (QR Code na tela, libera sozinho) ou **cartão** (página segura do Mercado Pago)
- Registro de km **manual com print** (a imagem é reduzida no celular antes de enviar) ou **pelo Strava** (opcional)
- **Ranking único** por km dentro do período do desafio (sem faixa etária, sem grupos)
- Barra de progresso; ao bater a meta a medalha entra na fila de envio sozinha
- Acompanhamento da medalha: Concluiu → Separando → Enviada (com rastreio) → Entregue

**Painel da Cactus** (`/admin`)
- Visão geral com números de cada desafio
- Criar/editar desafios (meta, valor, datas, vagas, capa, foto da medalha, regulamento) e publicar/despublicar
- Inscritos: busca, filtros, exportar planilha, consultar pagamento no Mercado Pago, confirmar/desfazer manualmente, gerar senha provisória, editar endereço, lançar km
- **Validação de km**: fila com o print ao lado, corrigir km, aprovar ou recusar com motivo (o atleta vê)
- **Envio das medalhas**: lista de quem concluiu com endereço, etapa, código de rastreio, botão de WhatsApp e planilha para etiquetas
- Financeiro por desafio (o que a Cactus recebe, taxa da plataforma, taxa do Mercado Pago)
- Avisos para os atletas
- Configurações: **botão Conectar conta Mercado Pago**, taxas do Mercado Pago, administradores

## Como o dinheiro funciona
- A Cactus define o valor da inscrição (ex.: R$ 42,99). Esse valor cai **inteiro** na conta Mercado Pago da Cactus.
- O atleta paga em cima disso: taxa da plataforma (5%, `TAXA_PLATAFORMA`) + taxa do Mercado Pago (PIX 0,99% / cartão 4,98%, ajustáveis no painel).
- A taxa da plataforma é separada automaticamente para a conta da Impulso (split do Mercado Pago: `application_fee` no PIX, `marketplace_fee` no cartão).
- Sem conta conectada, o site roda em **modo demonstração** (PIX fictício que se confirma em 8 segundos). Ótimo para apresentar à Cactus.

## Subir no Render (passo a passo)
1. **Turso**: crie o banco `cactusrunning` e gere um token. Guarde a URL `libsql://...` e o token.
2. **GitHub**: crie um repositório privado e suba esta pasta (o `.gitignore` já ignora `node_modules`, `.env` e o banco local).
3. **Render** → New → Web Service → escolha o repositório. Build: `npm install` · Start: `npm start`.
4. Em **Environment**, preencha as variáveis do `.env.example` (no mínimo `BASE_URL`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `SESSION_SECRET`, `ADMIN_EMAIL`, `ADMIN_SENHA`).
5. Depois do primeiro deploy, acesse `/admin` com o `ADMIN_EMAIL`/`ADMIN_SENHA`: esse é o **usuário master** (Impulso Esportivo). Em Configurações → Acessos ao painel, o master cria o login de cada pessoa da Cactus. Só o master vê e gerencia os acessos, e ele não pode ser removido.
6. **Mercado Pago**: na aplicação da Impulso em *Suas integrações*, cadastre a **Redirect URL** `BASE_URL/admin/mercadopago/retorno` e as notificações (Webhooks, evento *Pagamentos*) em `BASE_URL/webhooks/mercadopago`. Coloque `MP_CLIENT_ID` e `MP_CLIENT_SECRET` no Render.
7. A Cactus entra no painel → Configurações → **Conectar conta Mercado Pago** e autoriza. Pronto: o modo demonstração some.
8. (Opcional) **Strava**: crie a aplicação em strava.com/settings/api com o domínio do site e preencha `STRAVA_CLIENT_ID`/`STRAVA_CLIENT_SECRET`. Sem isso, os botões do Strava não aparecem.

> Dica do Render gratuito: cadastre um cartão na conta para não suspender o serviço se estourar os minutos de build, e use o UptimeRobot para evitar que o site durma.

## Rodar no computador
```
npm install
cp .env.example .env   # deixe TURSO_* vazio para usar um banco local (dados.db)
npm start              # http://localhost:3000  ·  painel em /admin
```

## Detalhes técnicos
- Sessões guardadas no banco (ninguém é deslogado quando o Render reinicia).
- Imagens (capas, medalhas e prints) ficam no banco, não no disco do Render (que é apagado a cada deploy). Os prints só aparecem para o painel.
- Webhook do Mercado Pago usa o `external_reference` (id da inscrição) que o próprio Mercado Pago devolve. Além dele, uma conciliação roda a cada 2 minutos e a tela do PIX consulta o status a cada 4 segundos.
- IDs de pagamento sempre gravados como texto.
- Horários exibidos no fuso de Brasília.
