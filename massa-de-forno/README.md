# Massa de Forno — Sistema de gestão do restaurante

API (back-end) para organizar o restaurante **Massa de Forno**: insumos, cardápio, mesas e
contas da mesa, pedidos (mesa, balcão e delivery), contas a pagar, contas a receber e relatórios.

As telas ficam em [`web/`](web/) (React). Já prontas: **cardápio público com pedido online** (página inicial, sem
login: delivery ou retirada), **cozinha** (comandas em tempo real), **mesas** (salão, juntar/trocar/dividir e QR codes), **pedido pelo QR code da mesa**, **primeiro acesso** (cadastro do dono),
**login**, **painel**, **pedidos (PDV)**, **caixa** (pagamento) e **usuários** (cadastro da
equipe); as outras entram
aos poucos. Veja [Telas](#telas-web).

## Stack

| Peça | Para quê |
|---|---|
| Node.js 22 + TypeScript (rodando com `tsx`) | linguagem e execução |
| Express 5 | servidor HTTP / rotas |
| Zod | validação dos dados que chegam na API |
| SQLite nativo do Node (`node:sqlite`) | banco de dados em um arquivo, sem instalar nada |
| `node:test` | testes automatizados |

## Como rodar

```bash
cd massa-de-forno
```

```bash
npm install
```

```bash
npm run seed
```

```bash
npm run dev
```

A API sobe em `http://localhost:3000`. O banco fica em `data/massa-de-forno.db`
(variáveis `PORT` e `DB_PATH` mudam isso). `npm run seed` **apaga** o banco e recria com
dados de exemplo (insumos, 5 pratos/bebidas com ficha técnica, 8 mesas, 3 contas a pagar e um
usuário de cada perfil: `dono`, `gerente`, `caixa`, `joao` (garçom) e `cozinha`, todos com a
senha `massa123` — só para desenvolvimento).

Outros comandos: `npm test` (testes), `npm run typecheck` (checagem de tipos).

A API é um processo só: uma consulta que varre uma tabela grande prende todas as telas. Por isso as
buscas do dia a dia usam índice (`src/db/schema.ts`), e `test/indexes.test.ts` falha se uma delas
passar a varrer uma tabela que cresce com o histórico. Bancos antigos ganham os índices ao subir.

**Cookie da sessão (`COOKIE_SECURE`)**. As telas entram por um cookie `HttpOnly`
(ver "Login e permissões"). Em produção, com https, rode a API com `COOKIE_SECURE=true`: o
cookie ganha `Secure` e o navegador só o manda por https. Sem https (desenvolvimento, rede
local), deixe sem a variável, senão o navegador não guarda o cookie e ninguém consegue entrar.
Sempre que a API sobe sem `COOKIE_SECURE=true`, o console mostra um **aviso de segurança**
(normal em desenvolvimento; em produção, ligue a variável) (o cookie iria também por http, sem criptografia); ela sobe assim mesmo.

**IP do cliente e proxy (`TRUST_PROXY`)**. Os limites de login e das rotas públicas contam por
IP. Quem fica na frente da API (o proxy `/api` do Vite, um nginx) repassa o IP real no header
`X-Forwarded-For`, mas qualquer um pode mandar esse header inventado; por isso a API só
acredita nele quando vem de um proxy confiável:
- **Padrão (`loopback`)**: só confia no header quando quem conecta é o próprio computador
  (`127.0.0.1`/`::1`): o proxy do Vite (que manda o header, `xfwd: true` em
  `web/vite.config.ts`) ou um nginx na mesma máquina. Quem conecta de fora e manda o header é
  ignorado: vale o IP da conexão.
- `TRUST_PROXY=false` (ou `0`): nunca confia (sempre o IP da conexão).
- `TRUST_PROXY=true`: tratado como `loopback` (confiar em tudo deixaria qualquer um escolher
  o próprio IP e fugir do limite de tentativas).
- `TRUST_PROXY=2`: quantidade de proxies na frente; ou uma lista de IPs/redes dos proxies:
  `TRUST_PROXY=10.0.0.5,10.0.1.0/24`. Valor inválido impede a API de subir, com mensagem.
- **nginx**: use `proxy_set_header X-Forwarded-For $remote_addr;` (sobrescreve o header que o
  cliente mandou, em vez de `$proxy_add_x_forwarded_for`, que o acrescentaria). Com o nginx na
  mesma máquina, o padrão já serve; em outra máquina, ponha o IP dele em `TRUST_PROXY`.
- **Túnel ou proxy local (ngrok, cloudflared e afins)**: ele conecta na API pelo
  `127.0.0.1`, então o padrão `loopback` acredita no `X-Forwarded-For` que ele repassa. Só use
  assim se o túnel **sobrescrever** esse header com o IP real de quem chamou (se ele repassar o
  header que veio da internet, qualquer um escolhe o próprio IP e foge dos limites). Se não
  tiver certeza, use `TRUST_PROXY=false`: aí todos que chegam pelo túnel contam como um IP só
  (o do túnel), o que é seguro mas divide os limites entre todos (ver o 429 em IP
  compartilhado, em "Pedido pelo QR code da mesa").
- IPv6 conta pela rede `/64` (um aparelho costuma ter a faixa inteira) e IPv4 escrito como
  IPv6 (`::ffff:1.2.3.4`) vira o IPv4.

## Telas (web)

Projeto separado em `web/` (React 19 + Vite + TypeScript), que conversa com a API. Com a API
rodando (passos acima), em outro terminal:

```bash
cd massa-de-forno/web
```

```bash
npm install
```

```bash
npm run dev
```

Abra `http://localhost:5173`: a página inicial é o **cardápio** para os clientes, sem login. A
equipe clica em **Área da equipe** e entra com um usuário do seed (ex.: `dono` / `massa123`);
depois do login vai para o painel (`/painel`).
O Vite repassa tudo o que começa com `/api` para a API em `http://localhost:3000` (outra
porta: variável `API_URL`), por isso a API não precisa de CORS.

- **Cores da casa**: marrom com tons de laranja. **Tema claro e escuro**: botão de lua/sol na barra de cima. A escolha fica salva no
  navegador; na primeira visita segue o tema do sistema.
- **Responsivo**: no computador o painel tem a fila de pedidos à direita; abaixo de 1200 px a
  fila desce para logo depois dos indicadores e o menu vira gaveta (☰); no celular as janelas
  (ex.: novo usuário) sobem de baixo.
- **Cardápio** (`/`, público): busca (sem diferenciar acento), abas por categoria e os pratos
  com ícone (sem foto), descrição, preço e, no combo, as opções de cada grupo com o acréscimo.
  Com o pedido pelo site aberto, cada prato tem − quantidade + (combo: **Montar**) e a barra de
  baixo **Finalizar pedido · R$ ...** leva à finalização; o carrinho fica salvo no aparelho. Com
  o site pausado, aparece um aviso e o cardápio volta a ser só para ver. **Seus pedidos** mostra
  os pedidos feitos deste aparelho nos últimos 2 dias, com a situação, e **Esquecer neste
  aparelho** (apaga os links dos pedidos, os dados lembrados, o carrinho e o nome/pedidos guardados pelo QR
  da mesa; aparece sempre que houver algo guardado, mesmo sem pedido em andamento). No topo, **Área da equipe** leva ao
  login (já logado: **Ir para o painel**); o login tem o link **Ver o cardápio** de volta. Um
  endereço que não existe cai no cardápio.
- **Finalizar pedido** (`/pedido`, público, sem conta): no estilo "falta só um passo", em
  cartões: **Seu pedido** (toque para ver, mudar quantidade ou tirar item), **Como quer
  receber?** (Delivery com a taxa ou Retirar no balcão, só os que estiverem ligados), nome,
  telefone (WhatsApp), endereço e complemento (só delivery), observação e **Lembrar meus dados
  neste aparelho** (opcional, desmarcado; desmarcar apaga na hora); **Total** com o detalhe (itens, entrega, desconto,
  gorjeta) calculado pela API; **gorjeta** opcional (Não, obrigado / R$ 2 / R$ 5 / outro
  valor); **cupom** (Usar → "Cupom válido" ou o erro); **Pagamento** na entrega/retirada:
  Pix, Dinheiro (com "troco para quanto?") ou Cartão. Botão fixo **Enviar pedido · R$ ...**.
- **Acompanhar o pedido** (`/pedido/<código>`, público): situação em etapas (recebido →
  na cozinha → saiu para entrega/pronto para retirar → entregue), recusado quando a loja não
  aceita (ou sozinho, depois de 2 h sem resposta — a página avisa enquanto espera), itens e valores; atualiza a cada 15 s. Não mostra nome, telefone nem endereço.
- **Pedido pelo QR code da mesa** (`/mesa/<código>`, público): o cliente aponta a câmera para
  o QR colado na mesa e vê o mesmo cardápio com "Mesa N" no topo, agora com − quantidade + e
  **Montar** no combo. A barra de baixo ("Ver meu pedido · R$ ...") abre o pedido: mudar
  quantidade, tirar item, nome (opcional, fica salvo no celular) e observação; **Enviar
  pedido**. Depois, **Seus pedidos** mostra cada um: esperando o garçom, na cozinha, pronto,
  entregue ou recusado (atualiza a cada 15 s; o celular lembra os pedidos que fez naquela
  mesa). QR inválido ou mesa inativa: aviso para chamar o garçom.
- **Mesas** (`/mesas`, salão, caixa e gestão): o salão em cartões, um por mesa, com número,
  lugares e cor do status (verde livre, laranja ocupada, marrom reservada, cinza inativa);
  ocupada mostra o nome, há quanto tempo está aberta, quanto falta pagar, "pedido em andamento" e as
  mesas juntadas ("+ mesa 4" / "junto com a mesa 3"). Filtro por status com contagem.
  Tocando numa mesa abre o painel (no celular, uma folha que sobe):
  - **livre/reservada**: **Abrir mesa** com nome e observação opcionais (a conta também abre
    sozinha no primeiro pedido; mesa sem nome ganha o nome **digitado no primeiro pedido da
    equipe** que tiver nome, e os pedidos seguintes com outros nomes não trocam; não vale para
    pedido do QR, pedido de comanda individual nem o nome do cadastro do cliente), **Reservar** / **Cancelar reserva** e **Tirar de uso**;
    inativa: **Reativar**;
  - **ocupada**: o nome da mesa com o lápis para **editar** (ou apagar); **Lançar pedido** (vai ao PDV já com a mesa escolhida), **Receber** (caixa:
    abre a conta no caixa), **Pré-conta**; os pedidos com status e total, e em cada um a
    **comanda** de quem é; criar **comandas individuais** e ver quanto falta em cada; subtotal,
    10%, desconto, já pago e falta pagar; **Juntar mesa** (livre entra na conta; ocupada tem a
    conta unida a esta), **Separar** uma mesa juntada, **Trocar de mesa** (a conta vai para uma
    mesa livre) e **Dividir a mesa** (leva os pedidos escolhidos para a conta de outra mesa);
    conta aberta sem nenhum pedido: **Liberar mesa** (caixa);
  - mesa juntada mostra a conta da principal e **Separar esta mesa**.
  Dono e gerente também têm **Nova mesa**, editar número e lugares (lápis no painel, só com a
  mesa sem conta) e a aba **QR codes**: um cartão por mesa com o QR, **Copiar link**, **Novo
  código** (o QR antigo para de funcionar; use se uma foto do QR vazou) e **Imprimir** (só os
  cartões, 3 por linha). Se o sistema estiver aberto em `localhost`, a tela avisa que esse
  endereço não abre no celular do cliente: abra pelo endereço da rede ou do site antes de
  imprimir. Rodando com `npm run dev`, cada cartão tem também **Testar tela (dev)**, que abre a
  tela do cliente daquela mesa sem ler o QR: é só para quem desenvolve conferir a tela, e não
  existe na versão final (`npm run build`). A cozinha não vê a tela de mesas.
- **Cozinha** (`/cozinha`, todos os perfis): as comandas enviadas, cada uma com mesa ou
  balcão/delivery e cliente, número do pedido (e do envio, quando é o 2º, 3º...), observação
  do pedido em destaque, itens com quantidade, "do Combo X" nas escolhas de combo e a
  observação de cada item. Três colunas: **Na fila**, **Em preparo** e **Prontos** (esperando
  o garçom). Botão grande por comanda (**Começar** → **Pronto** → **Entregue**); se os itens
  de uma comanda estão na fila e em preparo, cada item ganha seu botão e a comanda fica na
  coluna do mais atrasado; o que já ficou pronto vai para **Prontos** num cartão "parte do
  pedido" (ex.: a bebida do bar sai antes da lasanha). Além dos botões, dá para **segurar a
  comanda e soltar em outra etapa**: no computador, arrastando com o mouse até a coluna; no
  celular e no tablet em pé, segurando o dedo na comanda e soltando nas áreas que aparecem na
  ponta oposta da tela. Só anda para a frente, como os botões, e pode pular direto de **Na fila** para **Prontos** (`Esc` ou soltar
  fora cancela). Se o botão da comanda falha em algum
  item, os outros avançam e a tela diz quais não foram. Cronômetro por comanda: laranja a partir de 10 min do envio e
  vermelho a partir de 20 (nos prontos, 5 e 10 min esperando o garçom). Filtro por setor
  (cozinha, bar...), guardado no aparelho. **Ligar som**: um "plim" a cada comanda nova (o
  navegador exige um toque na tela antes de tocar; enquanto não houver, o botão mostra
  "Toque para ativar o som"). Atualiza a cada 5 s; se a rede cair,
  avisa e continua mostrando a última fila. Se outro aparelho já tinha mexido no item, a tela
  avisa e se atualiza em vez de pular uma etapa. No celular e no tablet em pé, as colunas
  viram abas com a contagem.
- **Estoque** (`/estoque`, cozinha e gestão — salão e caixa não veem), em três abas:
  - **Insumos**: lista com estoque, mínimo, custo, próxima validade e uma barra até o estoque
    ideal; selos "abaixo do mínimo", "negativo" (vendeu mais do que o registrado) e "vencendo"
    (lote vence em até 7 dias). Busca (sem ligar para acento) e filtros **Abaixo do mínimo** e
    **Vencendo**, com contagem. Tocando num insumo abre o painel com **Entrada** (quantidade em
    qualquer unidade aceita — kg/g, l/ml ou as de compra, como "saco (25 kg)", que já vem
    escolhida —, preço opcional que atualiza o custo, validade e lote), **Saída** (motivos
    prontos, em botões que quebram linha para todos aparecerem: quebra/perda, vencido, consumo
    interno, devolução) e **Contagem** (informa quanto
    tem; o sistema acerta a diferença), mais os lotes com saldo e as últimas 30
    movimentações. Dono e gerente também têm **Novo insumo** e o lápis para editar (nome,
    mínimo, ideal, custo, fornecedor preferido, unidade de compra e as unidades de compra,
    ex.: 1 caixa = 5 kg; a unidade de estoque não muda depois de cadastrado);
  - **Validades**: lotes com saldo vencidos e que vencem em até 3, 7, 15 ou 30 dias, com
    quantidade e valor ao custo do lote, e **Dar baixa** no que sobrou (com motivo);
  - **Compras**: **Precisa comprar** (a lista automática: o que está no ponto de pedido, com a
    sugestão na unidade de compra, custo estimado e fornecedor) e, para dono/gerente, **Gerar
    pedidos de compra** (um rascunho por fornecedor; avisa os insumos sem fornecedor). Abaixo,
    os pedidos de compra por status. No painel: **Marcar como enviado** (mostra a mensagem
    pronta para mandar ao fornecedor, com **Copiar texto**), **Receber mercadoria** (conferência
    item a item: quanto chegou, 0 = não veio, validade e lote; dono/gerente também ajusta o
    preço da nota e o vencimento da conta) e **Cancelar compra** (com motivo). Receber dá
    entrada no estoque e gera a conta a pagar.
- **Financeiro** (`/financeiro`, caixa e gestão — salão e cozinha não veem), em abas:
  - **A receber** (caixa e gestão): resumo (em aberto, vencidas, o que cai em até 7 dias com o
    líquido) e a lista por filtro — **Em aberto**, **Vencidas**, **Recebidas** e **Canceladas**
    (estas duas pelo mês de vencimento). Em cada conta pendente: **Caiu na conta** (repasse do
    cartão: baixa pelo líquido, sem passar pelo caixa), **Cliente pagou** (ex.: quitou o fiado;
    escolhe a forma, mostra a taxa e entra no caixa aberto — com o caixa fechado a tela avisa) e,
    só para dono e gerente, **cancelar**, que pede o motivo (até 200 caracteres; as canceladas
    mostram o motivo). **Nova conta a receber** para valores fora das vendas (ex.: encomenda paga
    depois); fiado exige o nome do cliente;
  - **A pagar** (dono e gerente): resumo (vencidas, vencem em até 7 dias, total em aberto e o
    pago no mês pela data do pagamento), filtros **Em aberto**, **Vencidas** e **Canceladas**,
    **categoria** e mês; em cada conta **Pagar**, editar e cancelar; **Nova conta a pagar** com
    categoria e fornecedor cadastrado ou nome livre. Mostra de onde veio a conta (compra #N,
    conta fixa do mês). **Pagar** abre **Quitar conta**: escolhe a forma (Pix, boleto,
    transferência, cartão, dinheiro do caixa, dinheiro fora do caixa, outros), o valor pago (a
    tela mostra juros/multa ou desconto), a data real (mostra o atraso), comprovante e
    observação. Quitada, a conta sai da lista e vai na hora para **Contas pagas** (botão "Ver em
    Contas pagas");
  - **Contas pagas** (dono e gerente): as quitadas pela data do pagamento (mês), com filtros de
    categoria e forma e busca por descrição, fornecedor ou comprovante; resumo do pago no mês,
    juros/multas (e quantas com atraso) e descontos. Cada conta abre os detalhes completos:
    forma, valor da conta e valor pago, vencimento, data do pagamento e atraso, quando e por
    quem foi registrado, caixa de onde saiu o dinheiro, comprovante, observações, categoria,
    fornecedor, origem e número;
  - **Contas fixas** (dono e gerente): os modelos (aluguel, energia, folha...) com valor, dia do
    vencimento, período e até que mês já foram gerados; o resumo avisa quais ainda não geraram
    a conta do mês. **Gerar contas do mês** (de 1 a 12 meses, sem duplicar), cadastrar, editar
    (o novo valor vale para os próximos meses) e desativar;
  - **Caixas** (dono e gerente): se o caixa está aberto agora e a diferença somada dos últimos
    30 fechamentos; cada caixa com abertura, fechamento, troco, vendas, contado e "bateu",
    "faltou R$ X" ou "sobrou R$ X". Tocando, abre o detalhe por forma de pagamento,
    suprimentos, sangrias, o dinheiro esperado na gaveta e cada sangria/suprimento/recebimento;
  - **Formas de pagamento**: taxa, prazo (D+N, na hora ou data informada), se entra na gaveta
    e se exige cliente. Dono e gerente cadastram (o código não muda depois), editam e desativam.
- **Relatórios** (`/relatorios`, só dono e gerente), em abas. As quatro primeiras usam o
  período escolhido no topo (hoje, ontem, 7 ou 30 dias, este mês, mês passado, **todo o período**
  ou datas à escolha; o "hoje" é o dia no fuso do restaurante — `VITE_APP_TIMEZONE` no build da
  tela, padrão `America/Sao_Paulo`, igual ao `APP_TIMEZONE` da API). **Todo o período** vai do
  primeiro registro do sistema até hoje, sem limite, e a tela mostra as duas datas; as datas à
  escolha continuam limitadas a um ano:
  - **Vendas**: faturamento (com líquido e taxas), número de vendas, ticket médio e contas
    vencidas; barras por canal e por forma de pagamento; vendas por hora (o pico) e média por
    dia da semana; estoque abaixo do mínimo;
  - **Produtos e CMV**: CMV real em R$ e % (verde até 35%, amarelo até 40%, vermelho acima),
    margem bruta, curva ABC (quantidade, faturamento, % e acumulado; lista quem não vendeu) e
    o custo por insumo;
  - **Equipe e cozinha**: por atendente (vendas, faturamento, ticket, 10% gerados, itens) e
    tempo de preparo por setor (fila, preparo, total e o pior) e os pratos mais demorados;
  - **Perdas**: total perdido ao custo, separado em saídas registradas, lotes descartados e
    diferença de inventário, por insumo e por motivo;
  - **DRE do mês**: escolhe o mês; faturamento − taxas − CMV − perdas = lucro bruto − despesas
    por categoria = resultado, cada linha com o % do faturamento;
  - **Fluxo de caixa**: informa-se o saldo de hoje (fica guardado na aba) e o horizonte (7 a
    90 dias); mostra o que entra e sai, o dia mais apertado (avisa se o saldo fica negativo) e
    a tabela dia a dia com o saldo (só dias com movimento ou todos).
- **Primeiro acesso** (`/primeiro-acesso`): com o banco sem nenhum usuário, o login manda
  para cá para criar a conta do **dono** (nome, usuário, senha e confirmação); depois entra
  direto, com a sessão que o próprio setup abriu (`GET /auth/session`, sem um segundo login). Com
  o sistema já configurado, a tela só avisa e leva ao login.
- **Login**: o login fica num cookie `HttpOnly` da API (`mdf_session`): a tela não guarda nem
  lê o token, e a API nem o devolve no corpo para a tela (um script injetado na página não
  consegue roubá-lo). Ao abrir, a tela pergunta `GET /auth/session` se ainda está logada (200 com
  `{ user: null }` sem login: nada de 401 no console); o token antigo que ficava no `localStorage` (`mdf.token`)
  é apagado na primeira carga. Toda chamada manda `X-Requested-With: massa-de-forno` (contra
  CSRF). Se a sessão expirar (401), volta para o login. Se ao abrir a tela a API não responder
  (sem rede, erro no servidor), a tela oferece **Tentar de novo** ou **Sair**. Continua no
  `localStorage` só o `deviceToken` (aparelho conhecido), que sozinho não dá acesso. Quem não
  tem conta pede ao dono ou gerente (não existe auto-cadastro de funcionário). Link
  **Privacidade e seus dados** no rodapé.
- **Pedidos** (`/pedidos`, salão, caixa e gestão — a cozinha não vê) tem as abas
  **Novo pedido** (o PDV, abaixo), **Acompanhar** (`/pedidos?aba=acompanhar`) e, só para dono e
  gerente, **Site** (`/pedidos?aba=site`): receber pedidos pelo site (abrir/pausar), delivery e
  retirada ligados ou não, **taxa de entrega** fixa e **pedido mínimo** (sem a taxa), e os
  **cupons** (código, % ou R$, mínimo, validade, limite de usos, ativo; mostra quantas vezes
  foi usado). Os pedidos do site chegam na caixa **Pedidos dos clientes (QR da mesa e site)**
  do Novo pedido, com Delivery/Retirada, telefone (toque para ligar), endereço, como vai pagar
  (e troco), cupom e gorjeta; **Aceitar e enviar à cozinha** ou **Recusar**.
  Na aba **Acompanhar**:
  - resumo no topo: **a confirmar** (pedido de cliente, do QR ou do site, que a equipe ainda não
    enviou: a cozinha não o vê), **na cozinha** (algum item na fila ou em preparo), **prontos
    para entregar** e **aguardando pagamento** (entregues ainda não pagos; na mesa, até pagar a
    conta); tocar num deles filtra a lista;
  - filtros: **Em andamento**, **A confirmar**, **Na cozinha**, **Prontos** e **Aguardando
    pagamento** (de qualquer dia),
    **Pagos** e **Cancelados** (pelo dia em que foram pagos/cancelados) e **Todos do dia**
    (abertos no dia); tipo (mesa, balcão, delivery); busca por número,
    cliente, mesa ou prato. Só a gestão escolhe o **dia** (os outros perfis veem hoje, regra
    da API); atualiza sozinho a cada 15 s;
  - cada linha: código, cliente ou mesa, número, hora, há quanto tempo, quem lançou (ou "pelo
    QR"), a cozinha ("2 de 3 prontos · 1 não enviado à cozinha"), situação e total;
  - tocar abre o **detalhe**: telefone e endereço (delivery), observação, cada item com a
    etapa e os horários (enviado, começou, pronto, entregue), escolhas do combo, motivo de
    cancelamento, valores e os pagamentos (balcão/delivery; na mesa, "pago na conta");
  - ações conforme o perfil: **Marcar prontos como entregues**; **Cobrar no caixa**
    (balcão/delivery, abre `/caixa?pedido=<id>`) ou **Conta da mesa** (caixa e gestão);
    **Lançar mais para a mesa** (vai ao PDV com a mesa); **Reimprimir comanda** (texto puro
    numa janela de impressão); **Cancelar item** e **Cancelar pedido** só dono/gerente, com
    motivo obrigatório.
- **Novo pedido / PDV**:
  - no topo, quando houver, **Pedidos dos clientes (QR code)**: mesa, nome, itens e total de
    cada pedido feito pelo QR que espera o garçom. **Enviar para a cozinha** (aí o estoque
    baixa) ou **Recusar** com um motivo (atalhos: pedido repetido, ninguém na mesa, item em
    falta, cliente desistiu) — o cliente vê "Recusado" no celular;
  - os **pedidos em aberto** (código, cliente/mesa, itens, tempo, status e valor). Em todas as
    telas da equipe, pedido de cliente que espera confirmação aparece como **A confirmar**
    (regra única em `web/src/lib/orders.ts`), nunca como se já estivesse na cozinha;
  - **cardápio** com busca e abas por categoria; cada prato tem ícone (sem foto), descrição,
    preço e − quantidade +. **Combo** abre uma janela para escolher as opções de cada grupo
    (com o acréscimo de preço, ex.: suco + R$ 3,00);
  - **painel do pedido**: Mesa / Balcão / Delivery; na mesa, escolhe a mesa pelo mapa (livre,
    ocupada — o pedido entra na conta aberta — ou reservada); cliente com busca no cadastro
    (preenche telefone e endereço); no delivery, telefone, endereço e taxa de entrega são
    pedidos antes de liberar o botão; observação do pedido e de cada item;
  - subtotal, taxa de serviço estimada (10% na mesa; o valor final sai na conta), entrega e
    total; **Enviar para a cozinha** (`send: true`). Ainda não há "Salvar sem enviar": falta
    a tela para enviar depois um pedido guardado, e um pedido parado travaria a conta da mesa;
  - mexer no nome de um cliente escolhido do cadastro desfaz a escolha e limpa o telefone e
    o endereço dele;
  - no celular/tablet o pedido fica numa barra fixa embaixo ("Ver pedido · R$ ...") que abre
    o painel por cima.
  - o pagamento é na tela **Caixa**.
- **Caixa** (`/caixa`, só caixa, gerente e dono; atualiza sozinho a cada 15 s):
  - barra do caixa: **Abrir caixa** com o troco inicial; aberto, mostra a hora, as vendas e o
    dinheiro que deve haver na gaveta, e **Fechar caixa** pede o valor contado e mostra se
    bateu, sobrou ou faltou. Sem caixa aberto a tela não recebe (regra da API);
  - lista **Mesas com conta aberta** e **Balcão e delivery a receber** (pedidos ainda não
    pagos); ao escolher um, abre o painel de pagamento (no celular/tablet, por cima da lista);
  - painel: o que foi consumido (por pedido, com o status); aviso de pedido ainda não entregue
    com o atalho **Marcar #N como entregue** (a API só fecha a conta com tudo entregue; só
    aparece para pedido que a cozinha já recebeu);
    **Pré-conta** (o texto da API para o cliente conferir); na mesa, **o que pagar**: conta
    toda ou só uma comanda individual; taxa de serviço liga/desliga; **desconto** só para
    dono/gerente (vale ao fechar a conta inteira); totais com o já pago e o que falta;
  - **dividir igualmente** fica **dentro da forma de pagamento** escolhida (primeiro toca em Pix,
    dinheiro…, depois divide): 2 a 20 pessoas, mesmo cálculo da API (os centavos que sobram vão
    para as primeiras), e **Usar uma parte** põe o valor de uma pessoa naquela linha; a cada
    parte paga, as próximas são recalculadas só entre quem ainda falta pagar;
  - formas de pagamento da API como botões; cada um vira uma linha com o valor (já vem com o
    que falta) e dá para misturar várias. No dinheiro, o campo **Recebido** calcula o **troco**
    (só na tela; a API guarda o valor da venda). "Outros" pede a data em que o dinheiro entra;
    **fiado** exige o nome do cliente;
  - o botão de baixo diz o que vai acontecer: "Receber R$ X e fechar", "Receber R$ X de
    Marina", "Receber R$ X (pagamento parcial)" ou por que não dá (falta valor, passou do
    total, caixa fechado...). Fechar a conta libera a mesa; a mensagem mostra o troco e o
    brinde de fidelidade, se o cliente ganhou.
- **Usuários** (`/usuarios`, só dono e gerente): lista com busca, perfil, situação e último
  acesso; **Novo usuário** (nome, usuário, perfil e senha inicial) e editar (nome, perfil, nova
  senha, ativar/desativar). As regras da API aparecem na tela: só o dono cria ou altera contas
  de **dono e de gerente** (para o gerente, esses perfis nem aparecem como opção, e os botões de
  editar e desbloquear dessas contas ficam desativados com a dica "Só o dono altera contas de
  dono e gerente"), e ninguém muda o próprio perfil nem se desativa. Usuário desativado não entra.
  Botão de cadeado **Desbloquear login** em cada usuário (limpa as tentativas erradas; conta
  de dono ou gerente só pelo dono). Abaixo, **Redes bloqueadas**: as redes com o login bloqueado por
  muitas tentativas (a do próprio aparelho aparece como "esta rede") e o botão **Liberar**.
- **Privacidade** (`/privacidade-gestao`, só dono e gerente), em abas:
  - **Aviso**: o contato (e-mail ou telefone/WhatsApp do restaurante, até 120 caracteres; a tela
    confere o formato como a API) que aparece no aviso de privacidade, e o link **Ver o aviso**;
  - **Clientes**: busca (anonimizados não aparecem); ao escolher, o cadastro, o resumo de
    compras, os **consentimentos** (fidelidade e marketing, liga/desliga com a data), **Exportar
    dados** (baixa um JSON com tudo o que o sistema tem do cliente), **Corrigir** (com a dica
    "Não anote dados de saúde aqui; alergias vão na observação do pedido" nas observações) e
    **Anonimizar** (só aparece para o **dono**; o gerente vê "Só o dono anonimiza um cliente"),
    que pede o motivo (pedido do titular, retenção ou outro) e um complemento curto opcional sem
    dado pessoal;
  - **Retenção**: as regras de prazo e o botão **Rodar agora**, com o resultado; se a trava
    segurar (relógio, salto, volume ou trilha), mostra o aviso; o botão **Rodar mesmo assim**
    só aparece para o **dono** (o gerente vê "peça ao dono");
  - **Auditoria**: a trilha (quando, o quê, sobre o quê e quem, com nome e usuário da época),
    com filtros de data, ação e usuário e paginação.
- **Aviso de privacidade** (`/privacidade`, público): que dados o restaurante trata (o
  cliente do cardápio e do QR não precisa de cadastro), para quê, por quanto tempo (1 ano sem
  compras = anonimização), o IP usado só para a segurança, em memória, e como pedir acesso,
  correção ou exclusão (pelo contato configurado ou, sem ele, "fale com a gerência no
  restaurante"). Link discreto **Privacidade e seus dados** no rodapé do cardápio, da página da
  mesa (abre em outra aba, para não perder o pedido) e do login.
- **Painel** (`/painel`, atualiza sozinho a cada 15 s):
  - indicadores: faturamento de hoje com a variação sobre ontem (só dono/gerente; para os
    outros, mesas ocupadas), pedidos em andamento (e quantos estão prontos) e aguardando
    pagamento com o valor a receber (para a cozinha, insumos em falta);
  - pratos mais pedidos nos últimos 7 dias, com a curva ABC (só dono/gerente; para os outros,
    o mapa das mesas);
  - estoque baixo;
  - fila à direita com busca: **Em andamento** (pedidos abertos, em preparo ou prontos) e
    **Aguardando pagamento** (contas de mesa com tudo entregue e saldo a pagar, e pedidos de
    balcão/delivery entregues e não pagos). Código de cada linha: `M3` = mesa 3, `B7` =
    balcão pedido 7, `D8` = delivery pedido 8.
- Menu: só aparecem os itens que o perfil pode usar (entre 1200 e 1365 px de largura o menu
  fica sem os ícones para caber). As telas ainda não feitas mostram
  "Esta tela ainda vai ser feita".

Comandos em `web/`: `npm run dev`, `npm run build` (gera `dist/`), `npm run preview`
(serve o `dist/`, com o mesmo repasse para a API) e `npm run typecheck`.

## Login e permissões

Toda rota exige login, menos `GET /health`, `GET|POST /auth/setup`, `POST /auth/login`,
`GET /auth/session` (diz quem está logado, ou `{ "user": null }`) e as rotas dos clientes em
`/public` (cardápio e pedido pelo QR code da mesa).

1. Entre com usuário e senha e receba um **token** (vale 12 horas, um turno):

   ```bash
   curl -X POST localhost:3000/auth/login -H 'content-type: application/json' \
     -d '{"username":"dono","password":"massa123"}'
   ```

2. Envie o token em todas as chamadas, no header `Authorization: Bearer <token>`.
   (As telas usam o cookie `mdf_session`, ver abaixo.) Nos exemplos abaixo, guarde-o numa variável:

   ```bash
   TOKEN=cole_o_token_aqui
   ```

Em um banco vazio (sem seed), o primeiro usuário é criado com `POST /auth/setup`
(`{"name","username","password"}`); ele vira o **dono**. Depois disso, o setup é bloqueado.
`GET /auth/setup` responde `{"available": true}` enquanto o primeiro acesso estiver liberado
(a tela de login usa isso para abrir o cadastro do dono).

| Perfil | O que pode fazer |
|---|---|
| `dono` / `gerente` | tudo: cadastros, usuários, descontos, cancelamentos, financeiro, relatórios e privacidade (contas de **dono e de gerente** só o dono cria, edita, troca a senha, desativa ou desbloqueia; o gerente cuida de caixa, garçom e cozinha) |
| `caixa` | o que o garçom faz + receber pagamentos (fechar pedidos e contas) e contas a receber |
| `garcom` | abrir mesas, lançar e acompanhar pedidos, ver a conta da mesa |
| `cozinha` | ver pedidos, avançar o preparo, registrar perdas/ajustes de estoque |

Regras de segurança:
- A senha é guardada com **scrypt** (hash + sal) e nunca volta na API. Do token também só
  guardamos o hash.
- **Cookie da sessão (telas)**: `POST /auth/login` e `POST /auth/setup` (que já deixa o dono
  logado) mandam o token também no cookie `mdf_session`: `HttpOnly` (o JavaScript da página não
  o lê), `SameSite=Strict`, `Path=/`, `Max-Age` de 12 h e `Secure` com `COOKIE_SECURE=true`
  (produção com https). Toda rota logada aceita o cookie **ou** `Authorization: Bearer` (se o
  header vier, vale ele). `POST /auth/logout` apaga a sessão e o cookie (sem login válido,
  responde 204 e só limpa o cookie). O token continua no corpo do login para clientes da API
  (pedido **sem** `X-Requested-With`); com o cabeçalho (as telas), o corpo não traz o `token`.
- **Sessão sem 401**: `GET /auth/session` (sem `requireAuth`) lê o cookie ou o Bearer e
  responde sempre 200: `{ "user": {...} }` ou `{ "user": null }` (sem token, token inválido,
  vencido ou usuário desativado).
- **CSRF**: requisição autenticada pelo cookie com método que não seja GET/HEAD precisa do
  cabeçalho `X-Requested-With: massa-de-forno`; sem ele, **403**. Outro site consegue fazer o
  navegador mandar o cookie, mas não consegue pôr esse cabeçalho (a API não libera CORS). Com
  `Authorization: Bearer` o cabeçalho não é exigido (o navegador não manda Bearer sozinho).
  `POST /auth/login` e `POST /auth/setup` vindos de **navegador** (com `Origin` ou
  `Sec-Fetch-Site`, que todo navegador atual manda) também exigem o cabeçalho (403 sem ele):
  outro site não consegue logar a vítima numa conta dele nem criar o dono num sistema recém
  instalado. Clientes da API (curl, scripts) não mandam esses cabeçalhos e seguem sem ele.
- Usuário ou senha errados dão a mesma mensagem (não revela quais usuários existem), e o
  usuário que não existe também passa pelo scrypt (contra um hash fictício): a demora da
  resposta não entrega quem existe.
- **Limite de tentativas** (contra força bruta), sem deixar que alguém tranque um colega
  errando a senha dele de propósito (padrão "aparelho conhecido" da OWASP):
  - **Usuário + IP**: 5 falhas seguidas (usuário exista ou não) bloqueiam essa combinação por
    15 min. Acertar a senha zera esse contador.
  - **Usuário, de qualquer IP**: 10 falhas em 15 min bloqueiam os logins desse usuário que
    **não** vêm de um aparelho conhecido. Acertar a senha não zera este (senão o acerto do
    dono liberaria quem ataca de vários IPs). As falhas feitas de um aparelho conhecido também
    contam aqui (pegam o ataque espalhado), mas não barram o próprio aparelho.
  - **IP**: 20 falhas em 15 min bloqueiam o IP (maior porque a equipe sai pelo mesmo IP).
    Como qualquer um no Wi-Fi do restaurante pode causar esse bloqueio (com nomes inventados),
    a gestão o vê e libera: `GET /users/blocked-networks` (IP, até quando, e `current` = é a
    rede de quem pergunta) e `POST /users/blocked-networks/unblock` `{ "ip": "..." }`, que
    limpa o bloqueio do IP e os de usuário + IP dessa rede (os bloqueios por usuário ficam;
    saem pelo desbloqueio do usuário; o de usuário + IP de uma conta de dono só sai se quem
    libera é dono, como no desbloqueio). Só dono e gerente; a tela pede confirmação para liberar
    uma rede que não é a do próprio aparelho. O IP aparece aqui só para segurança do login: fica
    em memória, some quando o bloqueio vence (15 min) e não vai para log (está no aviso de
    privacidade). A liberação entra na **trilha de auditoria** (quem e quando) com o IP
    **mascarado**: IPv4 sem o último número (`192.168.0.x`), IPv6 já agrupado na rede `/64`.
    Decisão: basta para reconhecer "foi a rede do restaurante" sem guardar o endereço exato de
    ninguém por um ano.
  - **Aparelho conhecido**: todo login certo devolve um `deviceToken` (aleatório; a API guarda
    só o hash, ligado ao usuário). A tela o grava no `localStorage` (`mdf.device.<usuário>`;
    sair não apaga, porque sozinho ele não entra em nada), troca pelo novo a cada login certo
    e o manda no corpo do próximo login (`{ username, password, deviceToken }`). Com um
    `deviceToken` válido daquele usuário, os bloqueios por usuário, usuário + IP e IP não
    barram: o dono entra do aparelho de sempre mesmo com alguém errando a senha dele em outro
    lugar. Limite próprio: 5 falhas por usuário + aparelho bloqueiam esse aparelho por 15 min
    e ele deixa de valer. A cada login o aparelho recebe um token novo; até 10 aparelhos por
    usuário (o mais antigo sai); cada um vale **30 dias** (`DEVICE_TTL_DAYS`).
  - **Token de aparelho que não vale** (bloqueado, vencido, inventado ou de outro usuário): é
    ignorado e o login segue o caminho comum, com os limites de usuário + IP, usuário e IP.
    Nunca dá 429 só por causa do aparelho; com a senha certa e sem outro bloqueio, entra e
    recebe um aparelho novo.
  - **Aparelhos esquecidos**: quando o dono/gerente redefine a senha de alguém ou o desativa,
    todos os aparelhos conhecidos dele deixam de valer. Na troca da **própria** senha, fica só
    o aparelho atual (o `deviceToken` mandado no corpo de `POST /auth/me/password`, se vier).
  - Bloqueado, o login responde **429** "Muitas tentativas. Tente de novo em N min." (com
    `Retry-After`), mesmo com a senha certa.
  - **Desbloquear**: `POST /users/:id/unlock` (dono/gerente; conta de dono só pelo dono), ou o
    botão de cadeado na tela de Usuários, limpa os bloqueios por usuário, usuário + IP e
    usuário + aparelho. O bloqueio de um IP inteiro não é do usuário e fica (aparelho conhecido
    já passa por cima dele; a gestão libera a rede em "Redes bloqueadas"). Entra na trilha de
    auditoria (quem desbloqueou e quando).
  - **Em memória** (escolha pela simplicidade, sem mudar o banco): contadores e aparelhos
    conhecidos zeram quando a API reinicia (todo mundo volta a ser "aparelho novo" até o
    próximo login certo). Cada mapa guarda no máximo 10.000 chaves. Chave nova com o mapa
    cheio: saem primeiro as vencidas, depois as que não estão bloqueadas (da mais antiga para
    a mais nova); **um bloqueio ativo nunca sai** (senão quem ataca lotaria o mapa com chaves
    inventadas para apagar o bloqueio). Se só sobrarem bloqueios, a falha nova não cabe e a
    tentativa leva 429 (vale também para os limites de `/public`). A contagem por usuário de
    quem **existe** fica num mapa à parte, sem esse teto (o tamanho dele é o número de
    usuários): lotar o mapa com nomes inventados não apaga as falhas já contadas do dono.
    Nomes que não existem continuam no mapa com teto. A faxina dos vencidos roda
    no máximo uma vez por minuto. Um servidor só; com vários processos, cada um teria os seus
    contadores.
  - Usuário com mais de 40 caracteres ou senha com mais de 200 é recusado na validação (400).
- Desativar um usuário ou a gestão trocar a senha dele derruba todos os logins abertos dele
  e esquece os aparelhos conhecidos dele. Trocar a **própria** senha (`POST /auth/me/password`,
  `{ currentPassword, newPassword, deviceToken? }`) derruba os outros logins e mantém o login
  e o aparelho conhecido em que a troca foi feita.
- A cada login, as sessões já vencidas são apagadas do banco.
- Cabeçalhos em todas as respostas: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none';
  frame-ancestors 'none'` (a API só devolve JSON/texto) e sem `X-Powered-By`. Login e rotas
  logadas respondem com `Cache-Control: no-store`. As telas têm
  `<meta name="referrer" content="no-referrer">` (o link do QR, que tem o código da mesa, não
  vaza para outros sites). **Pendente**: CSP das telas (fica para quando houver o servidor que
  entrega o `web/` em produção).
- **Desconto só por dono/gerente**, em qualquer lugar (pedido, conta da mesa, fechamento).
- Cada pedido guarda quem o lançou (`createdBy`) e cada conta de mesa quem a abriu (`openedBy`).

## Organização do código

```
src/
  server.ts            # sobe o servidor
  app.ts               # monta o Express: rotas + tratamento de erros
  services.ts          # cria os serviços e liga um ao outro
  db/                  # conexão, esquema (tabelas) e seed
  http/                # middlewares HTTP (login e permissões)
  shared/              # erros, datas, validações, senhas/tokens
  modules/
    users/             # usuários, login e sessões
    ingredients/       # insumos, movimentações, unidades de compra e lotes
    suppliers/         # fornecedores
    purchases/         # pedidos de compra e lista de compras automática
    products/          # cardápio e ficha técnica
    tables/            # mesas
    bills/             # conta da mesa: comandas, pagamentos parciais, juntar/dividir mesas
    customers/         # cadastro de clientes
    orders/            # pedidos (o "coração" do sistema)
    payables/          # contas a pagar e contas recorrentes
    receivables/       # contas a receber
    payment-methods/   # formas de pagamento (taxa, prazo)
    cash/              # caixa: abertura, sangria, suprimento, fechamento
    loyalty/           # fidelidade (cartão carimbo)
    reports/           # relatórios (resumo, ABC, CMV, DRE, fluxo de caixa...)
test/                  # testes (banco em memória)
docs/                  # documentação extra
```

Cada módulo tem dois arquivos:

- `*.service.ts` — **regras de negócio** + validação (Zod). Não sabe nada de HTTP.
- `*.routes.ts` — **rotas HTTP** finas: leem a requisição, chamam o serviço, devolvem JSON.

Assim as regras podem ser testadas direto, sem subir servidor (veja `test/`).

## Regras de negócio principais

**Dinheiro é sempre em centavos** (`priceCents: 4890` = R$ 48,90).

### Insumos
- Toda alteração de estoque vira uma **movimentação** (`entrada`, `saida`, `ajuste`, `consumo`),
  então o histórico sempre explica o saldo.
- `ajuste` = inventário: você informa a quantidade **contada** e o sistema calcula a diferença.
- `saida` manual não pode deixar o estoque negativo. Já o `consumo` dos pedidos pode
  (o prato já foi vendido) — saldo negativo indica que o estoque físico precisa de ajuste.
- `lowStock: true` quando o estoque está no mínimo ou abaixo.
- O custo do insumo (`costPerUnitCents`) é o da **última compra**, por unidade de estoque.

### Unidades e conversão
- Cada insumo tem uma **unidade de estoque** (`kg`, `g`, `l`, `ml`, `un`), que é a usada no
  saldo e nas fichas técnicas. Ela não muda depois que o insumo tem movimentações.
- `kg`↔`g` e `l`↔`ml` são convertidos automaticamente: dá para dar saída de `500 g` de um
  insumo controlado em `kg`.
- **Unidades de compra** são cadastradas por insumo, dizendo quanto valem no estoque:
  `PUT /ingredients/:id/units [{"name":"caixa","factor":5}]` (1 caixa = 5 kg). A
  `purchaseUnit` é a unidade em que ele costuma ser comprado (usada na lista de compras).
- Movimentações e compras aceitam `unit`; o preço informado é por essa unidade e o sistema
  converte (1 caixa a R$ 225,00 = R$ 45,00 o kg).

### Lotes e validade
- Toda **entrada** cria um **lote**, com validade (`expiresAt`) e código (`batchCode`) opcionais.
  Se o estoque estava negativo (vendeu mais do que tinha), parte da entrada cobre esse buraco e
  o lote fica só com o que sobrou: a soma dos lotes nunca passa do estoque.
- Saídas, ajustes para menos e o consumo dos pedidos tiram primeiro do lote que **vence antes**
  (PVPS/FEFO); lotes sem validade saem por último.
- `GET /ingredients/batches/expiring?days=7` lista os lotes com saldo que vencem em até N dias,
  incluindo os já vencidos (`expired: true`). Cada insumo mostra a próxima validade (`nextExpiry`).
- `POST /ingredients/batches/:id/discard` dá baixa no que sobrou do lote (saída com o motivo
  "Lote X vencido em ...").

### Fornecedores e compras
- Fornecedor tem CNPJ/CPF, contato, **prazo de pagamento** (`paymentTermDays`) e **prazo de
  entrega** (`leadTimeDays`). Cada insumo pode ter um **fornecedor preferido**.
- Pedido de compra: `rascunho → enviado → recebido` (ou `cancelado` antes de receber).
  - itens só mudam no rascunho; o preço padrão é o custo atual do insumo;
  - `POST /purchases/:id/send` marca como enviado (previsão = hoje + prazo de entrega) e
    `GET /purchases/:id/message` dá o texto pronto para mandar ao fornecedor;
  - `POST /purchases/:id/receive` faz a **conferência**: sem itens, tudo chegou como pedido;
    com itens, informa a quantidade que veio (0 = não veio), o preço da nota, a validade e o lote.
    A cozinha pode receber, mas só dono/gerente altera preço ou vencimento (`dueDate`).
- Ao receber, numa única operação:
  - entra no estoque (um lote por item, com a validade informada);
  - o custo dos insumos é atualizado com o preço da nota;
  - é gerada a **conta a pagar** do fornecedor (vencimento = hoje + prazo de pagamento, ou
    `dueDate`), ligada ao pedido de compra.
- Compra recebida não é cancelada: devolução é uma saída de estoque.
- `GET /suppliers/:id/prices` mostra o último preço pago por insumo a cada fornecedor.

### Lista de compras automática
- `GET /purchases/shopping-list` lista os insumos que chegaram ao **ponto de pedido**: estoque +
  o que já está a caminho (compras em rascunho ou enviadas) ≤ estoque mínimo.
- Sugere quanto comprar para voltar ao **estoque ideal** (`maxStock`; sem ele, o dobro do
  mínimo), na unidade de compra e arredondado para cima, com custo estimado, agrupado por
  fornecedor preferido.
- `POST /purchases/shopping-list/generate` cria um pedido de compra em **rascunho** por
  fornecedor. Insumos sem fornecedor voltam em `withoutSupplier`. Como os rascunhos contam
  como "a caminho", gerar de novo não duplica.

### Cardápio
- Cada produto tem uma **ficha técnica** (quanto de cada insumo ele usa).
- O sistema calcula o **custo (CMV)** e a **margem** do prato com base no custo dos insumos.
- Cada produto tem um **setor** de preparo (`cozinha` por padrão; ex.: `bar`, `sobremesas`).
  A comanda é separada por setor.
- **Pedido online** (`OnlineOrdersService`, `/public/online/...`, sem login nem cadastro):
  - delivery (vira pedido `delivery`, com a taxa fixa da configuração) ou retirada (vira
    pedido `balcao`); `source = 'cliente'`, então **espera a equipe aceitar** (`send`, quando o
    estoque baixa) ou recusar, como o pedido do QR;
  - **recusa automática**: pedido que ninguém aceitou em **2 horas** (`ONLINE_AUTO_REJECT_MS`;
    o servidor confere ao subir e a cada 5 min, `expireStale`) é recusado sozinho com o motivo
    "Recusado automaticamente…" (na trilha, cancelamento sem usuário com `rejectedSite` e
    `automatic`); nada foi cobrado nem baixado do estoque, o cupom fica livre e o cliente vê
    "Não aceito pela loja". A caixa da equipe mostra "recusa sozinho em N min" (vermelho nos
    últimos 15). **Aceito** = algum item já foi à cozinha, mesmo cancelado depois (troca de
    prato): esse pedido nunca é recusado sozinho, não conta nos limites de pedidos esperando,
    sai da caixa "para confirmar" (o prato novo vai à cozinha pelo `advance`/`send`, como em
    pedido da equipe; ou ao receber, no `close`), o garçom
    não pode mais recusá-lo e o cliente o vê "na cozinha" (`wasAccepted`, regra única);
  - pede só o necessário: nome, telefone e, no delivery, endereço (+ complemento); observação
    opcional; a forma de pagamento é só a **preferência** (Pix, dinheiro com troco ≥ total,
    cartão): paga-se na entrega/retirada, pelo caixa, como qualquer pedido;
  - **pedido mínimo** sobre os itens (sem a taxa); site **pausado** ou delivery/retirada
    desligados recusam o pedido;
  - **cupom**: código sem diferenciar maiúsculas; inválido, desativado, vencido (`validUntil`
    é o último dia) ou esgotado (`maxUses`, contam os pedidos não cancelados com o cupom, mesmo os que ficaram abaixo do mínimo depois: o cupom continua reservado para eles) → "Cupom inválido ou
    expirado"; abaixo do mínimo do cupom avisa o valor (e conta como tentativa errada no limite). O desconto é % dos itens (arredondado) ou
    valor fixo (até o valor dos itens) e vai para o `discount_cents` do pedido. As condições
    do cupom (tipo, valor, mínimo) ficam guardadas no pedido: mudar o cupom depois não mexe em
    pedido já feito. Se a equipe põe ou tira itens, o desconto é **recalculado** sobre os itens
    atuais com essas condições (fica na trilha `desconto.pedido`); abaixo do mínimo o desconto
    fica 0, mas o cupom continua no pedido e volta a valer se o subtotal subir. Desconto dado à
    mão pela gestão (editar o pedido ou no fechamento, com valor diferente) **substitui** o cupom;
  - **gorjeta** opcional (até R$ 200) em `tip_cents`: entra no total do pedido (e no que se
    paga, aparece no caixa), mas **não é faturamento**: os relatórios (faturamento, ticket,
    DRE, por canal/horário) usam o total sem gorjeta e mostram `tipsCents` à parte (a
    repassar à equipe; como lançar, confirmar com o contador); também não conta para a
    compra mínima da fidelidade. "Por forma de pagamento" e as taxas das formas incluem a
    gorjeta (é o que entrou: formas = faturamento + gorjetas; a taxa do cartão sobre a gorjeta
    hoje fica com a casa). O desconto não pode passar de itens + taxas (a gorjeta não
    "cobre" desconto);
  - a resposta traz um **código de acompanhamento** secreto (`tracking_code`, 24 caracteres
    aleatórios); `GET /public/online/orders/<código>` mostra só situação, itens e valores;
  - limites: 30 unidades por pedido; no máximo 30 pedidos do site esperando a loja e 2 por
    telefone (429); 5 envios por 10 minutos por IP; cotação 60/min por IP; 10 cupons inválidos
    por 10 minutos por IP (depois disso, só pedidos sem cupom passam); 30 códigos de
    acompanhamento errados por minuto por IP. Respostas com `Cache-Control: no-store`;
  - configuração (`PUT /online/settings`) e cupons só dono/gerente, com trilha de auditoria
    (`pedido_online.config` e `cupom.salvar`, com o antes → depois de cada campo mudado).
- **Cardápio público** (`GET /public/menu`, sem login): os produtos ativos com nome, descrição,
  categoria, tipo, preço e, no combo, os grupos com as opções ainda à venda (e o acréscimo).
  Não mostra ficha técnica, custo, margem nem setor. Combo com um grupo sem nenhuma opção à
  venda fica de fora (não daria para pedir).

### Combos
- Combo (`kind: "combo"`) tem preço fechado e **grupos de escolha**. Ex.: *Combo Executivo*
  (R$ 54,90) = grupo "Lasanha" (escolha 1: bolonhesa ou frango) + grupo "Bebida" (escolha 1:
  refrigerante, ou suco com **acréscimo** de R$ 3,00).
- Ao pedir, o garçom informa uma escolha por grupo:
  `{"productId": 6, "choices": [{"groupId": 1, "productId": 2}, {"groupId": 2, "productId": 5, "notes": "sem gelo"}]}`.
  Faltar escolha, escolher produto que não é opção ou mandar escolhas para um produto simples
  dá erro.
- Na cozinha, **cada escolha vira um item separado**, com status próprio e no setor certo
  (a lasanha vai para a cozinha e o suco para o bar). O combo mostra o status da escolha mais
  atrasada. O estoque sai pelas fichas técnicas dos produtos escolhidos.
- Observação no combo vale para todas as escolhas; observação na escolha vale só para ela.
- O custo do combo considera a opção mais cara de cada grupo (pior caso para a margem).
- Os grupos são trocados com `PUT /products/:id/combo`; pedidos antigos não mudam.

### Mesas e conta da mesa
- Status da mesa: `livre`, `ocupada`, `reservada`, `inativa`.
- Quando os clientes sentam, a mesa ganha uma **conta** (`bill`). Ela abre sozinha no primeiro
  pedido, ou antes, com `POST /tables/:id/open`. A mesa fica `ocupada`.
- **Todos os pedidos feitos na mesa entram na mesma conta.** O cliente pode pedir quantas
  vezes quiser: o prato principal, depois bebida, depois sobremesa.
- Um pedido **entregue** está concluído, mas **a mesa continua ocupada**: o cliente ainda
  está sentado.
- Pedido de mesa **não é pago sozinho**. Quem é paga é a conta:
  - total = soma de todos os pedidos (itens cancelados não contam) + taxa de serviço (padrão
    10%, pode ser mudada ou retirada na conta) − desconto;
  - dá para **pagar parte antes** (`POST /bills/:id/pay`), da conta ou de uma comanda;
  - `POST /bills/:id/close` paga o que falta (exatamente o que falta) e fecha. Só fecha quando
    todos os pedidos estão entregues ou cancelados;
  - ao fechar, os pedidos viram `fechado`, são geradas as contas a receber e **só então a mesa
    (ou as mesas juntadas) fica livre**.
- Se todos os pedidos foram cancelados, a conta é fechada sem pagamento (fica `cancelada`) e
  a mesa é liberada.
- Mesa com conta aberta não pode ser marcada manualmente como livre/reservada/inativa.
- A conta pode ter um **cliente cadastrado** (`customerId`), usado no fiado e no histórico.

### Comandas individuais e divisão da conta
- **Comanda individual**: `POST /bills/:id/tabs {"label":"João"}` cria uma comanda dentro da
  conta da mesa. Ao lançar o pedido, informe `tabId` para que ele vá para aquela comanda
  (dá para trocar depois com `PATCH /orders/:id {"tabId": ...}`).
- A conta mostra as **partes** (`parts`): cada comanda e a parte "Geral" (pedidos sem comanda),
  com subtotal, 10%, total, quanto já foi pago e quanto falta.
- **Pagar uma comanda**: `POST /bills/:id/pay {"tabId":1,"payments":[...]}`. A pessoa paga a
  sua parte e vai embora; a mesa continua ocupada até a conta ser fechada.
- **Dividir igualmente**: `GET /bills/:id/split?people=3` mostra quanto cada um paga do que
  falta (os centavos que sobram vão para os primeiros: 3667 + 3667 + 3666).
- **Pré-conta**: `GET /bills/:id/receipt` (ou `?tabId=1`) devolve o extrato em texto para o
  cliente conferir, com o que já foi pago e o que falta.
- Desconto ou cancelamento que deixe o total menor que o já pago é recusado.

### Juntar, separar e transferir mesas
- **Juntar**: `POST /bills/:id/tables {"tableId":3}`. Se a mesa 3 estiver livre, ela passa a
  fazer parte da conta. Se ela tiver conta aberta, aquela conta é **unida** a esta: pedidos,
  comandas, pagamentos já feitos e mesas vêm junto, e a conta antiga fica com status `unida`.
  Pedido lançado em qualquer mesa juntada cai na mesma conta.
- **Separar**: `DELETE /bills/:id/tables/3` **desfaz a junção** da mesa 3: o que era dela volta
  para ela.
  - Se ela tinha conta própria antes de juntar (a conta `unida`), essa conta **reabre** com as
    mesas, comandas, pagamentos e o desconto que trouxe (`origin_bill_id` em `bill_tables`,
    `bill_tabs` e `receivables` guarda de onde vieram). Pedido de uma comanda que volta vai junto,
    mesmo lançado por outra mesa, e pagamento feito nessa comanda depois de juntar também
    (quem já pagou não paga de novo): pagamento de comanda segue a comanda; pagamento sem
    comanda segue a conta de onde veio. Pedido numa comanda que fica e já tem pagamento fica
    onde foi pago. Em junções em cadeia, cada mesa separada devolve só o que era dela (uma mesa
    extra de uma conta juntada ganha conta própria só com os pedidos dela; o resto volta quando
    a mesa principal daquela conta for separada).
  - Se ela não tinha conta e há pedido lançado nela, abre uma conta nova.
  - Com pedido, a mesa fica **ocupada**; sem pedido, **livre**.
  - O que foi pago na conta juntada depois de juntar (fora das comandas que voltam) fica na
    conta principal; se alguma das duas ficar com pago maior que o total, a separação é
    recusada e nada muda, com uma mensagem dizendo o que fazer (cancelar o pagamento no
    financeiro ou fechar a conta juntada antes). Também é recusada se uma comanda que volta já
    foi paga e as duas contas têm taxa de serviço diferente (iguale a taxa antes).
  - Desconto que muda de conta (inclusive nas contas do meio de uma cadeia) entra na trilha
    (`desconto.conta`) com quem separou.
  - A mesa principal não se separa: transfira a conta.
- **Transferir**: `POST /bills/:id/transfer {"toTableId":5}` muda a conta para outra mesa livre.
- **Dividir a mesa**: `POST /bills/:id/move-orders {"orderIds":[4,5],"toTableId":6}` move pedidos
  para a conta de outra mesa (abre uma se ela estiver livre), para pagarem separado.

### Clientes
- Cadastro com nome, telefone (guardado só com dígitos e único), e-mail, endereço de entrega,
  complemento, aniversário e observações. As **observações** são do atendimento (garçom e
  caixa veem e editam, ex.: "prefere sem cebola") e **não devem ter dado de saúde** (dado sensível na LGPD): alergia vai
  na observação do pedido. A tela mostra a dica "Não anote dados de saúde aqui; alergias vão na
  observação do pedido" (`CUSTOMER_NOTES_HINT`). A API **não** filtra palavras: por decisão do
  dono, a proteção é só o aviso na tela (filtro por palavra não pega tudo).
- **Consentimentos** (`loyaltyConsentAt`, `marketingConsentAt`; null = sem consentimento):
  `POST /customers` aceita `loyaltyConsent` e `marketingConsent` (`true` grava a data de agora;
  sem eles, nada é marcado; marcar é só de dono/gerente: garçom e caixa recebem 403). Depois, `PUT /customers/:id/consents` `{ "loyalty": bool,
  "marketing": bool }` (dono/gerente) liga (mantém a data original se já estava ligado) ou
  desliga (apaga a data). Toda mudança entra na trilha de auditoria. Marketing só é registrado
  (o sistema não envia nada). Desligar a **fidelidade** apaga na hora os carimbos pendentes e os
  prêmios **não resgatados** (com os carimbos que os formaram); os prêmios já resgatados ficam
  (são parte de uma venda). A trilha guarda quantos saíram e quantos ficaram.
- Busca por nome ou telefone: `GET /customers?q=ana` ou `?q=11999990000`. O telefone só entra
  na busca com **8 dígitos ou mais** (pedaço curto de número casaria com muita gente); `%` e
  `_` digitados são texto, não curinga.
- **Garçom e caixa** precisam digitar ao menos 3 letras ou números (espaços e símbolos não
  contam; sem isso, 400 "Digite ao menos 3 letras ou números para buscar"), recebem no máximo
  **10** clientes e só os ativos (`includeInactive` é ignorado): veem o cliente que estão
  atendendo, não a base inteira. Dono e gerente listam todos, inclusive inativos. O texto da
  busca (`q`) tem no máximo 80 caracteres (400 acima disso).
- **Limite de buscas**: garçom e caixa fazem no máximo **60 buscas por minuto** cada um
  (`STAFF_SEARCHES_PER_MINUTE`, contado por usuário; busca recusada por ser curta também conta).
  Passou disso, **429** "Muitas buscas de clientes. Tente de novo em N s." (com `Retry-After`).
  Dono e gerente não têm limite. Contador em memória (zera ao reiniciar a API).
- **Telefone repetido** (cadastrar ou editar): 409. Garçom e caixa recebem só "Telefone já
  cadastrado"; dono e gerente recebem também o nome e o id do cliente que já tem o número.
- **O que cada perfil recebe** (minimização, LGPD), em todas as rotas de cliente (buscar, ver,
  cadastrar e editar):
  - **Garçom e caixa**: só o que o atendimento usa: `id`, `name`, `phone`, `address`,
    `addressNotes` (nome para chamar, telefone e endereço para o delivery) e `notes` (as
    observações do atendimento, ex.: "prefere sem cebola"). Nada de e-mail, aniversário,
    situação nem histórico. **O que podem alterar**: nome, telefone, endereço e observações
    (no PDV, ao escolher um cliente cadastrado, "Obs. do cliente" com Editar). **E-mail,
    aniversário, ativar/desativar o cadastro e marcar consentimento (fidelidade e marketing,
    também ao cadastrar) são só de dono e gerente**: mandar `email`, `birthDate`, `active`,
    `loyaltyConsent: true` ou `marketingConsent: true` como garçom ou caixa dá **403** e nada
    muda (`false`, que não marca nada, é aceito). Cliente **inativo** é como se não
    existisse: 404 em `GET`/`PATCH /customers/:id` e em `/loyalty/customers/:id` (e
    `/rewards`). O cartão fidelidade (carimbos e prêmios) continua em
    `GET /loyalty/customers/:id`, para o resgate; a tela ainda não o mostra.
  - **Dono e gerente**: o cadastro inteiro, inclusive inativos, e o **histórico** em
    `GET /customers/:id`: compras, total gasto, ticket médio, última compra e o que está em
    aberto em formas que exigem cliente (`requires_customer`, ex.: fiado). Conta de mesa paga
    conta como compra se é dele **ou** se tem pedido dele (`orders.customer_id`).
- Tamanhos máximos: nome 80, telefone 20, e-mail 120, endereço 200, complemento 100,
  observações 300.
- **Direitos do titular (LGPD art. 18)**, tudo na trilha de auditoria:
  - **Acesso** (dono/gerente): `GET /customers/:id/export` devolve um JSON
    (`Content-Disposition: attachment`) com o cadastro, os consentimentos, carimbos e prêmios da
    fidelidade, o resumo, os pedidos (com itens e o que foi pago), as contas de mesa, as
    **comandas** ligadas a ele (com o valor pago em cada uma) e os pagamentos ligados ao cliente.
  - **Correção** (dono/gerente): `PATCH /customers/:id` (já existia).
  - **Eliminação** (**só o dono**): `POST /customers/:id/anonymize` com
    `{ "reason": "pedido_do_titular" | "retencao" | "outro", "note"?: "..." }` (motivo
    obrigatório; `note` até 100 caracteres e sem dado pessoal: e-mail ou número com 8+ dígitos
    dão 400). Numa transação: nome vira "Cliente anonimizado #id"; telefone, e-mail, endereço,
    complemento, aniversário, observações e consentimentos são apagados; `active = 0` e
    `anonymizedAt`; na fidelidade saem os carimbos pendentes e os prêmios não resgatados (os
    **resgatados ficam**, ligados ao item do pedido, sem dado pessoal); nos pedidos, contas de
    mesa, comandas e contas a receber ligados a ele, as cópias de contato viram "Cliente
    anonimizado" (nome) e vazio (telefone e endereço de entrega), e os textos digitados —
    observação e motivo de cancelamento do pedido e dos itens, observação da conta de mesa,
    observação e motivo de cancelamento da conta a receber — viram `[anonimizado]` (vazio
    continua vazio). Vendas, valores e recebíveis continuam (relatórios e histórico não mudam).
    A trilha guarda o motivo, o complemento, os carimbos e prêmios removidos e os prêmios
    mantidos. O gerente exporta e corrige, mas não anonimiza (403).
  - O banco roda com `PRAGMA secure_delete = ON`: o que é apagado ou sobrescrito é zerado no
    arquivo. **Backups feitos antes da anonimização ainda contêm os dados** do cliente até serem
    descartados (ao restaurar um backup antigo, anonimize de novo quem já tinha pedido).
  - **Recusa com 409**: cliente com conta pendente em forma que **exige cliente identificado**
    (`requires_customer`, ex.: fiado; "receba ou cancele antes de anonimizar": a dívida precisa
    de alguém identificado para ser cobrada) ou com pedido/conta de mesa em andamento (o
    delivery ainda precisa do endereço). Já anonimizado: 409.
  - Cliente anonimizado **não aparece em busca** nenhuma (nem com `includeInactive`) e não pode
    ser alterado nem reativado (`PATCH` e consentimentos dão 409): se voltar, é um cadastro
    novo (o telefone fica livre).
- Pedido com `customerId`: nome, telefone e (no delivery) endereço vêm do cadastro quando não
  são informados. Garçom e caixa só ligam o pedido (`POST /orders`, `PATCH /orders/:id`) a
  cliente **ativo**: inativo dá 404, como nas rotas de cliente.

### Pedidos
- Tipos: `mesa` (pago pela conta da mesa), `balcao` e `delivery` (pagos pedido a pedido).
- **Delivery só é registrado** (endereço, telefone, taxa de entrega). Chamar entregador é
  feito **fora** do sistema.
- O preço do item é "congelado" no momento do pedido.
- Limites dos pedidos da equipe: até 99 unidades por item; nome do cliente 80, telefone 20,
  endereço de entrega 303 (endereço + " - " + complemento do cadastro), observação do pedido
  300, do item 200, motivo de cancelamento/recusa 200. Na conta da mesa: nome 80, observação
  300, nome da comanda 40.
- Desconto (no pedido ou na conta da mesa) não pode passar do subtotal + taxas: o total nunca
  fica negativo.
- O perfil **cozinha** recebe os pedidos (`GET /orders`, `GET /orders/:id` e as respostas de
  avançar o preparo) com `customerId`, `customerPhone` e `deliveryAddress` em `null`: ela vê o
  nome, não o cadastro, o contato nem o endereço do cliente. A tela da cozinha usa
  `/kitchen/queue`, que não muda.
- **Quem não é gestão** (garçom, caixa e cozinha) só recebe pedidos **ativos, criados hoje ou
  fechados hoje** (fuso do restaurante; o balcão das 23h pago à 0h30 continua visível), não o histórico com nomes, telefones e endereços de clientes:
  - `GET /orders`: os outros filtros (`status`, `type`, `date`) valem por cima disso. O
    `date` é o dia **no fuso do restaurante** (o pedido das 22h30 em São Paulo é daquele dia,
    mesmo que em UTC já seja o seguinte). `closedDate` filtra pelo dia em que o pedido foi
    pago ou cancelado (mesma regra de fuso). Exceção:
    `?billId=` de uma conta de mesa **aberta ou aberta hoje** traz todos os pedidos dela, mesmo
    os de outro dia (conta que começou ontem ou absorveu a de outra mesa).
  - `GET /orders/:id` e **toda ação por id** (`/advance`, `/items/:itemId/advance`, `/send`,
    `/deliver`, `/tickets`, `PATCH`...): mesmo corte (pedido ativo, de hoje ou de conta de mesa
    do dia); fora dele, 404. Trocar o id na URL não lê nem mexe em pedido antigo.
  - **Contas de mesa** (`/bills`): garçom e caixa só recebem contas **abertas, abertas hoje
    ou fechadas hoje** (fuso do restaurante; dá para reimprimir a pré-conta que virou a meia-noite). `GET /bills` não traz as outras (os filtros valem por cima disso) e
    `GET /bills/:id`, `/bills/:id/receipt` e as demais rotas `/bills/:id/...` dão 404. Os pedidos dentro da conta passam pelo
    mesmo corte e pelo que o perfil pode ver. As telas (mesas, caixa, painel) só pedem contas
    abertas, então nada muda para elas. Abrir conta, editar a conta e criar comanda com
    `customerId` de cliente inativo dá 404 para garçom e caixa (como no pedido).
  - Dono e gerente veem todos os pedidos e todas as contas.

### Pedido pelo QR code da mesa (cliente, sem login)
- Cada mesa tem um **código secreto** aleatório (`tables.qr_token`), que vai no link do QR
  (`/mesa/<código>`). A mesa é sempre achada pelo código, nunca pelo número, então não dá para
  pedir em nome de outra mesa trocando um número. Só dono/gerente veem os códigos
  (`GET /tables/qr-codes`) e podem trocar o de uma mesa (`POST /tables/:id/qr-code`): o antigo
  para de funcionar. Mesa inativa não recebe pedido pelo QR, e mesa **reservada** sem conta
  aberta também não (o garçom abre a conta quando os clientes da reserva chegam).
- `POST /public/tables/<código>/orders` com `items` (como no pedido da equipe, combos com
  `choices`), `customerName` e `notes` opcionais. O pedido entra na **conta da mesa** (abre uma
  se for o primeiro) com `source: "cliente"`, mas **não vai para a cozinha**: os itens ficam
  `pendente` e o estoque não baixa até o garçom confirmar com `POST /orders/:id/send` (o atalho
  `POST /orders/:id/advance` não envia pedido do QR ainda não aceito).
- O garçom também pode **recusar** (`POST /orders/:id/reject` com `reason`), só pedidos do QR
  ainda não aceitos. **Aceito** = algum item já foi à cozinha, mesmo que cancelado depois (troca
  de prato; regra única `wasAccepted`, a mesma do pedido do site): aí não dá mais para recusar,
  o pedido sai da caixa "para confirmar" e do limite de pedidos esperando, o item novo vai à
  cozinha pelo `advance`/`send` como em pedido da equipe, e o cliente vê "na cozinha". Se foi o próprio QR que abriu a conta (ninguém da equipe abriu,
  sem cliente, nome, observação, desconto, taxa mudada, comanda nem mesa juntada) e ela ficou sem pedido e
  sem pagamento, a conta é
  cancelada e a mesa volta a ficar livre: quem só "testou" não prende a mesa. Conta aberta
  pelo garçom nunca é cancelada assim.
- Limites contra abuso: até 20 linhas e 30 unidades por pedido, até 20 de cada item,
  observações curtas (140 caracteres no item e na escolha do combo, 200 no pedido), e no
  máximo **3 pedidos do QR esperando o garçom** (não aceitos) na mesma mesa (o quarto recebe 429 "aguarde a
  confirmação").
- O cliente acompanha só os pedidos que fez: `GET /public/tables/<código>/orders?ids=8,9`
  devolve, de cada pedido do QR **daquela mesa** que seja da conta aberta agora (ou recusado
  nas últimas 2 h numa conta que ficou vazia e foi cancelada), os itens, o total e a situação
  (`aguardando`, `na_cozinha`, `pronto`, `entregue`, `fechado` ou `recusado`). Nada da equipe
  (quem lançou, custos) aparece, nem o que clientes de visitas anteriores pediram.
- Limites (em memória; zeram ao reiniciar a API), por IP do aparelho:
  - **Códigos inválidos**: 30 respostas 404 de código de mesa (código que não existe, formato
    errado, mesa inativa) por minuto por IP. Passou disso, o IP leva 429 em todo
    `/public/tables/...` até o minuto acabar, inclusive com o código certo (senão a diferença
    404 x 429 entregaria o acerto). Quem usa um código válido não gasta este limite: só conta o
    404 marcado no ponto que valida o código; o 404 de produto inexistente num pedido feito com
    código válido não conta.
  - **A troca deste limite**: fechar o "oráculo" (ninguém testa milhares de códigos para achar
    um que vale) tem um custo: o limite é por IP, e num **IP compartilhado** (Wi-Fi do
    restaurante, rede do celular com CGNAT, `TRUST_PROXY=false` atrás de um túnel) os erros de
    um aparelho contam para todos. Se alguém nessa rede chutar 30 códigos em um minuto (ou
    muitos clientes abrirem um link de QR quebrado/antigo), todos os clientes daquele IP levam
    429 no QR até o minuto acabar e precisam chamar o garçom. Por isso o limite é folgado
    (30/min) e dura só 1 minuto; trocar o código de uma mesa (`POST /tables/:id/qr-code`) faz
    os QR impressos antigos darem 404, então reimprima logo.
  - **Código válido**: 120 requisições por minuto por IP + código.
  - **Pedido**: 10 envios por minuto por IP + código (mesmo os recusados por dados inválidos).
  - **Cardápio** (`/public/menu`): 300 por minuto por IP.
  - Passou do limite: 429 com mensagem (ex.: "Muitos pedidos seguidos. Aguarde um minuto ou
    chame o garçom.") e `Retry-After`. O código só vira chave do limite depois de validado (formato
    e mesa existente). Atrás de proxy, veja `TRUST_PROXY` em "Como rodar".
- Respostas de `/public/tables/...` levam `Cache-Control: no-store`.
- Enquanto houver pedido do QR não enviado, a conta da mesa não fecha (como qualquer pedido
  não entregue): o garçom envia ou recusa.

### Cozinha: status por item, tempos e comanda
- **Cada item tem seu status**: `pendente → na_fila → em_preparo → pronto → entregue` (ou
  `cancelado`), e o sistema grava a hora de cada passagem:

  | Etapa | De → até | Campo |
  |---|---|---|
  | fila | enviado → começou | `times.queueMinutes` |
  | preparo | começou → pronto | `times.prepMinutes` |
  | espera para servir | pronto → entregue | `times.waitDeliveryMinutes` |
  | total | enviado → entregue | `times.totalMinutes` |

- O garçom lança os itens (ficam `pendente`) e **envia para a cozinha** com
  `POST /orders/:id/send` (ou `"send": true` ao criar o pedido). Cada envio recebe um número
  (comanda 1, 2, 3...), e **é no envio que o estoque é baixado**.
- O envio devolve as **comandas por setor**, em texto de 42 colunas (impressora térmica de
  80 mm), com mesa/balcão/delivery, número do envio, horário local, garçom, itens, combo e
  observações. Reimpressão: `GET /orders/:id/tickets?batch=1&format=text`.
- A cozinha vê a fila em `GET /kitchen/queue?sector=cozinha` (do mais antigo ao mais novo, com
  minutos de espera, observação do pedido e `statusSince`, a hora em que o item entrou na
  etapa atual) e avança cada item com `POST /orders/:id/items/:itemId/advance`. Mande
  `{"from": "na_fila"}` (o status que a tela mostra): se o item já tinha mudado em outro
  aparelho, a resposta é 409 e nada muda, em vez de pular uma etapa.
  `POST /orders/:id/deliver` entrega de uma vez tudo o que está pronto.
- O **status do pedido é calculado a partir dos itens**: `aberto` (tem item pendente),
  `em_preparo` (algo na fila ou em preparo), `pronto` (tudo pronto ou entregue), `entregue`
  (tudo entregue); e os finais `fechado` (pago) e `cancelado`.
- `POST /orders/:id/advance` é um atalho: envia os pendentes ou, se não houver, avança todos os
  itens uma etapa.
- Item `pendente` pode ser removido. Item já enviado só pode ser **cancelado por dono/gerente**
  (com motivo): deixa de ser cobrado, mas o insumo usado não volta ao estoque. Combo é
  cancelado inteiro. Se todos os itens forem cancelados, o pedido é cancelado.
- Pedido de balcão pode ser pago antes de ficar pronto: o que estiver pendente vai para a
  cozinha no pagamento, e a cozinha continua acompanhando os itens normalmente.
- Os horários das comandas usam o fuso do restaurante (`APP_TIMEZONE`, padrão
  `America/Sao_Paulo`); no banco tudo fica em UTC.
- **Fechar** (balcão/delivery: `POST /orders/:id/close`; mesa: `POST /bills/:id/close`) exige
  que a soma dos pagamentos seja exatamente o total. Aceita vários pagamentos (dividir entre
  Pix e cartão, por exemplo).
- Cancelar o pedido (dono/gerente) exige motivo, cancela todos os itens e não devolve ao
  estoque o que já foi preparado. Na mesa, cancelar um pedido não libera a mesa.

### Formas de pagamento
- Ficam numa tabela editável (`/payment-methods`). Cada forma tem **taxa** (% da maquininha ou
  do app de vale), **prazo** para o dinheiro cair, se é **dinheiro em espécie** (entra na
  gaveta do caixa) e se **exige cliente** (fiado).
- Já vêm cadastradas (taxas e prazos são exemplos; ajuste ao seu contrato):

  | código | taxa | prazo | observação |
  |---|---|---|---|
  | `dinheiro` | 0% | na hora | entra na gaveta |
  | `pix` | 0% | na hora | |
  | `cartao_debito` | 1,5% | D+1 | |
  | `cartao_credito` | 3,5% | D+30 | |
  | `fiado` | 0% | D+30 | exige nome do cliente |
  | `outros` | 0% | data informada (`dueDate`) | |

- Dá para criar outras (ex.: `vale_refeicao` com 6% e D+30) e desativar as que não usa.
  Mudar taxa ou prazo vale para os próximos pagamentos.

### Caixa
- **Nenhum pagamento é aceito com o caixa fechado.** Abra o turno com o troco inicial:
  `POST /cash/open {"openingCents":20000}`. Só existe um caixa aberto por vez.
- Todo pagamento (mesa, balcão, delivery, de qualquer forma) é registrado no caixa aberto.
- **Sangria** (`POST /cash/withdrawals`): retirada de dinheiro da gaveta (não pode passar do
  que tem). **Suprimento** (`POST /cash/deposits`): reforço de troco.
- **Fechamento** (`POST /cash/close {"countedCents":...}`): informa o dinheiro contado e o
  sistema mostra o **esperado** (troco + entradas em dinheiro + suprimentos − sangrias) e a
  **diferença** (negativa = faltou). O resumo traz o total por forma de pagamento.
- `GET /cash/current` mostra o caixa aberto com os totais até agora. O histórico de caixas
  (`/cash/sessions`) é só para dono/gerente.

### Contas a receber
- Geradas automaticamente ao pagar uma conta de mesa ou um pedido de balcão/delivery, uma por
  forma de pagamento. Formas com prazo 0 (dinheiro, Pix) já nascem **recebidas**; as demais
  ficam pendentes até a data prevista.
- Cada conta guarda o valor **bruto**, a **taxa** (`feeCents`) e o **líquido** (`netCents`).
- Dar baixa (`POST /receivables/:id/receive`):
  - sem corpo: o dinheiro caiu na conta (ex.: repasse do cartão);
  - com `{"paymentMethod":"dinheiro"}`: o cliente veio pagar (ex.: quitou o fiado). Entra no
    caixa aberto como recebimento, e a forma/taxa passam a ser as do pagamento real.
- Também podem ser lançadas manualmente (ex.: encomenda para festa). Com forma que exige
  cliente (fiado), o nome do cliente é obrigatório.
- **Cancelar** (`POST /receivables/:id/cancel` `{ "reason": "..." }`): só **dono e gerente**
  (caixa: 403), só conta pendente, com motivo obrigatório (até 200 caracteres). Guarda
  `canceledBy`, `canceledAt` e `cancelReason` e entra na trilha (`recebivel.cancelar`) com o
  valor e a forma de pagamento (sem o nome do cliente nem o motivo digitado).
- **Quem vê**: caixa, gerente e dono veem a lista inteira de contas a receber, de qualquer
  data, com o nome do cliente. É uma **decisão do dono** (o caixa precisa achar o fiado de
  quem vem pagar); diferente de pedidos e contas de mesa, aqui não há o corte "só de hoje".

### Contas a pagar
- Categorias: fornecedor, aluguel, energia, água, gás, salário, imposto, manutenção, outros.
- "Vencida" é calculado: pendente com vencimento antes de hoje (`?status=vencida`).
- **Quitar** (`POST /payables/:id/pay`, só dono/gerente): `{ "method": "pix", "paidAmountCents":
  15200, "paidDate": "2026-12-23", "reference": "E2E...", "notes": "..." }`. Forma obrigatória
  (`pix`, `boleto`, `transferencia`, `cartao`, `dinheiro_caixa`, `dinheiro`, `outros`); valor
  pago padrão = valor da conta (maior = juros/multa, menor = desconto), **sem limite** de quanto
  pode passar ou faltar; data padrão = hoje, **sem limite** de quão antiga, mas nunca no futuro; comprovante até 100 e observação até 300 caracteres. Guarda quem registrou
  (`paid_by`) e quando (`paid_at`). **`dinheiro_caixa`** exige caixa aberto e sai da gaveta como
  **sangria** (não passa do dinheiro que há nela) com descrição neutra ("Pagamento de conta a
  pagar #N": o caixa vê a gaveta, e o texto da conta pode ter nome e salário); a conta guarda a
  movimentação. Entra na trilha (`pagavel.pagar`) com valor, valor pago, forma, data do
  pagamento, movimentação do caixa, categoria e id do fornecedor (sem o comprovante nem a
  observação). A tela pede para não pôr CPF nem chave Pix pessoal no comprovante/observação.
- Conta paga devolve `payment` (forma, quem, valor pago, `adjustmentCents`, data real,
  `daysLate`, comprovante, observação, caixa). `GET /payables?status=paga&paidFrom=&paidTo=`
  filtra pela data real e vem da mais recente para a mais antiga.
- **Cancelar** (`POST /payables/:id/cancel` `{ "reason": "..." }`): só dono/gerente (checado
  no serviço), só pendente, motivo obrigatório (até 200 caracteres). Guarda `canceledBy`,
  `canceledAt` e `cancelReason` e entra na trilha (`pagavel.cancelar`) com o valor, a categoria
  e o id do fornecedor (sem o nome dele nem o motivo digitado). A tela pede o motivo.

### Contas recorrentes
- Modelos de contas fixas (aluguel, energia, folha...) com valor, **dia do vencimento** e
  período (`startMonth`, `endMonth` opcional, no formato AAAA-MM).
- `POST /recurring-payables/generate {"month":"2027-01","months":3}` gera as contas a pagar
  desses meses (padrão: só o mês atual). **Não duplica**: cada modelo gera no máximo uma conta
  por mês, então pode rodar quantas vezes quiser (ex.: todo dia 1º).
- Dia 31 (ou 29/30) em mês mais curto vence no último dia do mês.
- Reajustar o valor muda só os próximos meses; desativar o modelo para de gerar.
- Pode apontar um fornecedor cadastrado (`supplierId`). As geradas pelo recebimento de compra
  trazem `purchaseOrderId`.

### Fidelidade (cartão carimbo)
- Protótipo no formato "a cada N compras, ganhe um prêmio". Configuração em
  `PUT /loyalty/settings`: ativo, carimbos para completar (`stampsRequired`), valor mínimo da
  compra (`minPurchaseCents`), produto-prêmio (`rewardProductId`, produto simples) e validade
  do prêmio em dias (`rewardValidDays`, opcional). Cada mudança entra na trilha
  (`fidelidade.config`, com o antes e o depois dos campos alterados).
- **Só com consentimento** (`loyaltyConsentAt`, ver "Clientes"): sem ele a venda não dá
  carimbo e o resgate é recusado (409 "O cliente não aceitou participar da fidelidade"). Revogar
  para de dar carimbos e apaga na hora os carimbos pendentes e os prêmios não resgatados (os
  resgatados ficam). Enquanto houver prêmio do cliente num pedido em andamento, revogar é
  recusado (409: feche, cancele o pedido ou tire o item antes). Se um prêmio resgatado voltar
  (item removido/cancelado, pedido cancelado) e o cliente estiver sem consentimento, o prêmio é
  apagado com os carimbos que o formaram em vez de voltar a `disponivel`.
  `GET /loyalty/customers/:id` mostra `consent` e `revokeWouldRemove` `{ stamps, rewards }`
  (o que revogar apagaria agora); a tela de Privacidade mostra esses números num aviso de
  confirmação antes de desligar a fidelidade.
- **Carimbo**: cada venda paga de um **cliente cadastrado** (com consentimento) com valor ≥ mínimo ganha um carimbo:
  pedido de balcão/delivery com `customerId`, ou conta de mesa com `customerId` (uma conta =
  um carimbo). Ao completar o cartão, o prêmio é liberado (vem em `loyaltyReward` na resposta
  do pagamento) e começa um cartão novo.
- **Resgate**: `POST /orders/:id/redeem {"rewardId":1}` coloca o produto-prêmio no pedido a
  **preço zero** (vai para a cozinha como qualquer item). O pedido precisa ser do dono do prêmio
  (no pedido ou na conta da mesa). Se o item for removido/cancelado ou o pedido cancelado, o
  prêmio volta a ficar disponível. Prêmio vencido não é aceito. Um pedido de balcão/delivery
  só com o prêmio (total zero) fecha sem pagamentos: `POST /orders/:id/close {}`.
- `GET /loyalty/customers/:id` mostra o cartão: carimbos, quantos faltam e prêmios disponíveis.

### Privacidade (LGPD) e trilha de auditoria
- **Quem é titular**: clientes cadastrados (delivery, fidelidade) e a própria equipe. O cliente
  do cardápio e do QR da mesa **não** tem cadastro: no máximo o nome que ele digita no pedido.
- **Base legal** de cada dado (**a confirmar com assessoria jurídica**): delivery = execução do
  pedido; vendas, pagamentos e caixa = obrigação legal (fiscal/contábil; prazo de guarda a
  confirmar com o contador); fidelidade e marketing = consentimento, separado e revogável; IP
  nos limites de login e das rotas públicas = legítimo interesse (segurança), só em memória.
- **Aviso de privacidade**: página pública `/privacidade`. `GET /public/privacy` (sem login)
  devolve `{ contact, customerRetentionDays }`; o contato é um **e-mail** ou um
  **telefone/WhatsApp** com DDD (10 a 13 dígitos; aceita espaço, `+`, `()`, `.` e `-`), até 120
  caracteres; outro texto dá 400 com a mensagem do formato esperado. Guardado em
  `app_settings.privacy_contact` e trocado por `PUT /settings/privacy-contact`
  `{ "contact": "..." | null }` (dono/gerente; vazio = sem contato). Por ser contato
  institucional, a trilha guarda o valor anterior e o novo. O seed deixa vazio (nada de contato
  real no repositório).
- **Trilha de auditoria** (`audit_log`: `at`, `user_id`, `user_username` e `user_name` — a
  "foto" de quem fez, gravada no registro, não muda se a conta for renomeada —, `action`,
  `entity`, `entity_id`, `details` em JSON curto, até 500 caracteres). Gravada pelo
  `AuditService.record` dentro da mesma transação da ação. Registra: usuários (criar, editar
  nome, perfil, desativar/ativar, redefinir senha, desbloquear, liberar rede), cancelamento de
  pedido (inclusive o pedido do cliente recusado: `rejectedQr` na mesa, `rejectedSite` no site, e
  `automatic` quando foi a recusa automática das 2 h) e de item, desconto (pedido e conta, de quanto para
  quanto), abertura e fechamento de caixa (esperado, contado, diferença), cancelamento de conta
  a receber (valor e forma), **preço** de produto (`PATCH /products/:id`, antes e depois),
  **ficha técnica** (`PUT /products/:id/recipe`, custo estimado antes e depois), **custo de
  insumo** digitado (`PATCH /ingredients/:id`, antes e depois), **taxa e prazo** de forma de
  pagamento (antes e depois), configuração da **fidelidade**, **QR da mesa** trocado (sem o
  código), **cadastro e edição de cliente** (quem fez e os nomes dos campos que mudaram, ex.:
  "observações", nunca os valores), LGPD (exportar, anonimizar com motivo, consentimentos,
  retenção e trava da retenção)
  e mudança do contato de privacidade (anterior e novo). **Sem dado pessoal de cliente** em
  `details`: só ids, valores, perfis e categorias (nada de nome, telefone, endereço, motivo
  digitado nem IP de cliente; o IP de rede liberada vai mascarado). `user_id` null = o próprio
  sistema (retenção automática e recusa automática do pedido do site, que leva `automatic`).
- `GET /audit?from=&to=&action=&userId=&page=&pageSize=` (dono/gerente): mais recentes
  primeiro, com `username` e `userName` de quem fez (do próprio registro); datas no fuso do
  restaurante; `pageSize` até 200 (padrão 50). Devolve `{ items, total, page, pageSize }`.
- **Retenção** (`PrivacyService.runRetention`):
  - clientes cuja última venda ligada a eles (pedido de balcão/delivery fechado, conta de mesa
    encerrada dele ou com comanda ou pedido dele, ou pagamento ligado a ele; conta juntada a
    outra vale pela conta final, e conta que ficou vazia porque os pedidos mudaram de mesa conta
    como visita) — ou, se nunca compraram, o cadastro — tem mais de **365 dias**
    (`CUSTOMER_RETENTION_DAYS`) são anonimizados com a mesma
    função do pedido do titular (motivo `retencao`); quem tem conta pendente em forma que exige
    cliente (fiado), ou pedido, comanda ou conta de mesa em andamento, é pulado; cadastro com
    menos de 365 dias nunca entra; erro num cliente conta em `failed` e a rodada segue com os outros;
  - a trilha de auditoria guarda **5 anos** (`AUDIT_RETENTION_DAYS` = 1825 dias; prazo a
    **confirmar com o contador**); o que passa disso sai;
  - sessões de login vencidas também saem;
  - pedidos do site (delivery/retirada) fechados ou cancelados há mais de **90 dias**
    (`ONLINE_ORDER_RETENTION_DAYS`), ou criados há mais de 90 dias e nunca terminados, perdem
    nome, telefone, endereço, observações (do pedido e dos itens), motivos de cancelamento
    (viram "(removido)"), troco, o código de acompanhamento e o nome copiado para a conta a
    receber, com o motivo de cancelamento dela (o pedido, os valores e a venda ficam); pedido com
    **fiado em aberto** guarda só nome e telefone de quem deve até a conta ser paga ou cancelada
    (perdoada) — o resto sai já; no pagamento misto (ex.: Pix + fiado), o nome fica só na conta do
    fiado em aberto e sai das outras. Pedido **cancelado sem nunca ter sido aceito** (nenhum item
    foi à cozinha: recusado à mão ou sozinho depois de 2 h) perde os dados depois de **30 dias**
    (`ONLINE_REJECTED_RETENTION_DAYS`): não houve venda e pode ser trote com o telefone de outra
    pessoa. Enquanto houver conta em aberto numa forma que exige cliente,
    ela não pode deixar de exigir (e mudar isso vai para a trilha);
  - **trava** (a referência são as rodadas registradas desde a última **forçada**, que reinicia
    a referência; assim um relógio adiantado uma vez não trava para sempre):
    - `relogio`: há rodada registrada com hora **depois de agora** (o relógio voltou);
    - `salto`: agora está mais de **30 dias** (`RETENTION_MAX_GAP_DAYS`) depois da última rodada
      não futura (`at <= agora`): relógio adiantado?;
    - `volume`: os candidatos que **seriam de fato anonimizados** (sem fiado em aberto nem
      pedido em andamento) passam de **5** (`RETENTION_GUARD_MIN`, para a base pequena do
      começo não travar sempre) **e de 20%** (`RETENTION_MAX_SHARE`) dos clientes não
      anonimizados (ativos ou não);
    - `trilha`: a faxina apagaria mais de 5 registros **e** mais de 20% da trilha;
    travada, a rodada não faz nada (nem a faxina): volta com `blocked` `{ reason, message,
    candidates, activeCustomers }`, entra na trilha (`retencao.travada`) e a rodada automática
    só escreve um aviso no log. A execução manual mostra o aviso e só roda com
    `{ "force": true }`, que **só o dono** pode mandar (gerente: 403; a trilha marca `forced`);
  - roda ao subir a API e a cada 24 h (`setInterval` com `unref` em `server.ts`; o log mostra
    só números) e por `POST /privacy/retention/run` `{ "force"?: true }` (dono/gerente; `force`, só o dono), que
    devolve `{ anonymized, skipped, failed, auditPurged, sessionsPurged, onlineOrdersCleared, cutoff, ranAt, blocked }`.
- **Funcionários desligados**: a conta só é desativada (a trilha e os pedidos apontam para
  ela). Prazo de retenção dos dados de funcionários: **decisão pendente** (a confirmar com
  contador/advogado, por causa das obrigações trabalhistas).
- **Incidente** (vazamento, acesso indevido): ainda não há registro no sistema; o plano de
  comunicação à ANPD e aos titulares fica a definir com a assessoria jurídica.

### Relatórios
- Todos usam o **fuso do restaurante** (`APP_TIMEZONE`, padrão `America/Sao_Paulo`): uma venda
  fechada às 22h30 conta naquele dia, mesmo que em UTC já seja o dia seguinte.
- Período por `?from=AAAA-MM-DD&to=AAAA-MM-DD` (padrão: hoje; máximo de um ano) ou `?all=true`:
  do primeiro registro (pedido, conta de mesa ou estoque) até hoje, sem limite; aí a média por
  dia da semana conta a partir da primeira venda. `GET /reports/period?all=true` diz as datas.
  O DRE continua por mês (ou from/to). Uma **venda** = uma conta de mesa paga ou um pedido de
  balcão/delivery pago.
- Os relatórios que percorrem as vendas andam em **lotes de 250**, e entre um lote e outro a API
  atende as outras telas: um período longo demora alguns segundos, mas não prende o caixa nem a
  cozinha. Se a tela desiste (trocou de aba ou de período), o relatório para no lote seguinte.
  Períodos de mais de um mês rodam no máximo **dois por vez**; os outros esperam na fila.
- As vendas do período são carregadas em lote (`BillsService.getSales`, `OrdersService.getMany`):
  buscar uma por uma travava a API inteira em períodos longos.
- Só dono/gerente.

| Relatório | O que mostra |
|---|---|
| `/reports/summary` | vendas, faturamento bruto, taxas, líquido, ticket médio, por forma de pagamento e canal; contas pendentes/vencidas; estoque baixo |
| `/reports/products` | mais e menos vendidos com **curva ABC** (A = produtos que somam os primeiros 80% do faturamento, B = até 95%, C = o resto, incluindo quem não vendeu) |
| `/reports/cmv` | **CMV real**: custo do que foi consumido (ao custo dos lotes usados) × faturamento de produtos, em % e por insumo |
| `/reports/sales-by-time` | vendas por **hora** e por **dia da semana**, com média por dia (para escalar equipe) |
| `/reports/waiters` | por atendente (quem abriu a conta / lançou o pedido): vendas, **ticket médio** e **10% gerados** |
| `/reports/prep-times` | **tempos de preparo** médios (fila, preparo, total e o pior) por setor e por produto |
| `/reports/losses` | **perdas**: saídas registradas (quebra, vencimento, descarte de lote) e diferenças de inventário, por insumo e motivo |
| `/reports/dre` | **DRE simplificado** do mês (`?month=AAAA-MM`): faturamento − taxas − CMV − perdas − despesas = resultado |
| `/reports/cash-flow` | **fluxo de caixa projetado** dia a dia (`?days=30&openingBalanceCents=`): a receber (líquido) − a pagar, saldo e o dia mais apertado |

Simplificações a saber:
- O CMV é contado quando a cozinha recebe o pedido (baixa de estoque); o faturamento, quando
  a venda é paga. Em períodos curtos pode haver diferença de um dia.
- No DRE, compras de fornecedor não são despesa: viram estoque e entram no CMV quando consumidas.
  Despesas entram pelo vencimento (competência), estejam pagas ou não; a paga entra pelo valor
  que saiu de fato (com juros/multa ou desconto).
- Descontos e taxa de serviço são da venda inteira; na curva ABC conta o preço dos itens.

## Endpoints

| Método | Rota | O que faz |
|---|---|---|
| GET | `/health` | verifica se a API está no ar (público) |
| GET | `/public/menu` | cardápio para os clientes (público, sem custo nem ficha técnica) |
| GET | `/public/online` | pedido pelo site: `{active, deliveryEnabled, pickupEnabled, deliveryFeeCents, minOrderCents}` (público) |
| POST | `/public/online/quote` | cotação: `{type, items, couponCode?, tipCents?}` → itens, taxa, desconto, gorjeta, total (público) |
| POST | `/public/online/orders` | pedido delivery/retirada (público; espera a equipe) → pedido + `trackingCode` |
| GET | `/public/online/orders/:código` | acompanhar o pedido do site (público; sem dados pessoais) |
| GET | `/online/settings` | configuração do pedido pelo site (salão, caixa, gestão) |
| PUT | `/online/settings` | mudar a configuração (dono/gerente) |
| GET | `/online/coupons` | cupons, com quantas vezes foram usados (dono/gerente) |
| POST | `/online/coupons` | criar cupom (dono/gerente) |
| PUT | `/online/coupons/:id` | editar cupom (dono/gerente) |
| GET | `/public/tables/:código` | mesa do QR code: `{number}` (público) |
| POST | `/public/tables/:código/orders` | cliente faz o pedido pelo QR (público; espera o garçom) |
| GET | `/public/tables/:código/orders?ids=` | cliente acompanha os pedidos que fez (público) |
| GET | `/public/privacy` | aviso de privacidade: `{contact, customerRetentionDays}` (público) |
| GET | `/auth/setup` | `{available}`: se o primeiro acesso ainda está liberado (público) |
| POST | `/auth/setup` | primeiro acesso: cria o dono (público, só com banco vazio) |
| POST | `/auth/login` | entrar: `{ username, password, deviceToken? }` -> token (sem `X-Requested-With`) + `deviceToken` e cookie `mdf_session` (público; navegador precisa do `X-Requested-With`) |
| GET | `/auth/session` | quem está logado: `{ user }` ou `{ user: null }`, sempre 200 (público) |
| POST | `/auth/logout` | sair (invalida o token e apaga o cookie) |
| GET | `/auth/me` · POST `/auth/me/password` | meu usuário / trocar minha senha |
| GET/POST | `/users` | listar / criar usuário (dono e gerente) |
| GET/PATCH | `/users/:id` | ver / editar (nome, perfil, ativo, senha) |
| POST | `/users/:id/unlock` | desbloquear o login (limpa as tentativas erradas; dono e gerente) |
| GET | `/users/blocked-networks` | redes com o login bloqueado (IP, até quando, se é a rede de quem vê; dono e gerente) |
| POST | `/users/blocked-networks/unblock` | liberar uma rede: `{ "ip": "10.0.0.9" }` (dono e gerente) |
| GET/POST | `/ingredients` | listar (`?lowStock=true`) / criar insumo |
| GET/PATCH | `/ingredients/:id` | ver / editar |
| GET/POST | `/ingredients/:id/movements` | histórico / registrar entrada, saída, ajuste (aceita `unit`) |
| PUT | `/ingredients/:id/units` | unidades de compra do insumo |
| GET | `/ingredients/:id/batches` | lotes com saldo (`?includeEmpty=true`) |
| GET | `/ingredients/batches/expiring` | lotes vencendo (`?days=7`) |
| POST | `/ingredients/batches/:id/discard` | descartar o que sobrou do lote |
| GET/POST | `/suppliers` | listar (`?q=`) / cadastrar fornecedor |
| GET/PATCH | `/suppliers/:id` | ver / editar |
| GET | `/suppliers/:id/prices` | último preço pago por insumo |
| GET/POST | `/purchases` | listar (`?status=&supplierId=`) / criar pedido de compra |
| GET/PATCH | `/purchases/:id` | ver / editar (itens só no rascunho) |
| POST | `/purchases/:id/send` | marcar como enviado |
| GET | `/purchases/:id/message` | texto do pedido para o fornecedor |
| POST | `/purchases/:id/receive` | receber (estoque + lote + conta a pagar) |
| POST | `/purchases/:id/cancel` | cancelar (antes de receber) |
| GET | `/purchases/shopping-list` | lista de compras automática |
| POST | `/purchases/shopping-list/generate` | gerar pedidos de compra em rascunho |
| GET/POST | `/products` | listar (`?category=massas`) / criar produto |
| GET/PATCH | `/products/:id` | ver / editar |
| PUT | `/products/:id/recipe` | substituir ficha técnica |
| PUT | `/products/:id/combo` | substituir grupos de escolha do combo |
| GET/POST | `/tables` | listar (`?status=livre`) / criar mesa |
| GET | `/tables/qr-codes` | códigos dos QR codes das mesas (dono/gerente) |
| POST | `/tables/:id/qr-code` | trocar o código do QR da mesa (dono/gerente) |
| GET/PATCH | `/tables/:id` | ver / editar |
| POST | `/tables/:id/status` | marcar `livre`, `reservada` ou `inativa` (sem conta aberta) |
| POST | `/tables/:id/open` | clientes sentaram: abre a conta da mesa |
| GET | `/tables/:id/bill` | conta aberta da mesa, com pedidos e total |
| GET | `/bills` | listar contas (`?status=aberta&tableId=1&date=`; fora da gestão, só abertas ou de hoje) |
| GET/PATCH | `/bills/:id` | ver / editar (cliente, taxa de serviço, desconto) |
| POST | `/bills/:id/tabs` | criar comanda individual |
| POST | `/bills/:id/pay` | pagamento parcial (da conta ou de uma comanda) |
| GET | `/bills/:id/split?people=N` | divisão igual do que falta |
| GET | `/bills/:id/receipt` | pré-conta em texto (`?tabId=` para uma comanda) |
| POST | `/bills/:id/close` | **pagar o que falta, fechar e liberar a(s) mesa(s)** |
| POST | `/bills/:id/tables` | juntar mesa (livre ou com conta) |
| DELETE | `/bills/:id/tables/:tableId` | separar mesa juntada |
| POST | `/bills/:id/transfer` | transferir a conta para outra mesa |
| POST | `/bills/:id/move-orders` | mover pedidos para outra mesa (dividir) |
| GET/POST | `/customers` | buscar (`?q=`) / cadastrar cliente |
| GET/PATCH | `/customers/:id` | ver (gestão: cadastro + histórico; garçom/caixa: só contato) / editar |
| GET | `/customers/:id/export` | exportar tudo do cliente em JSON (LGPD; dono/gerente) |
| POST | `/customers/:id/anonymize` | anonimizar o cliente com `{ reason, note? }`, mantendo as vendas (LGPD; só o dono) |
| PUT | `/customers/:id/consents` | ligar/desligar consentimento de fidelidade e marketing (dono/gerente) |
| GET | `/audit` | trilha de auditoria (`?from=&to=&action=&userId=&page=&pageSize=`; dono/gerente) |
| POST | `/privacy/retention/run` | rodar a retenção agora (dono/gerente); `{ force: true }` passa pela trava (só o dono) |
| PUT | `/settings/privacy-contact` | contato do aviso de privacidade (dono/gerente) |
| GET/POST | `/orders` | listar (`?status=ativos&type=delivery&date=2026-12-21`; fora da gestão, só ativos ou de hoje) / abrir pedido |
| GET/PATCH | `/orders/:id` | ver, com `createdByName` e `payments` (forma e valor; a cozinha não recebe) (fora da gestão, só ativo, de hoje ou de conta de mesa do dia) / editar dados (cliente; desconto e taxa só em balcão/delivery) |
| POST | `/orders/:id/items` | adicionar item (combo: com `choices`) |
| DELETE | `/orders/:id/items/:itemId` | remover item pendente |
| POST | `/orders/:id/items/:itemId/cancel` | cancelar item já enviado (dono/gerente) |
| POST | `/orders/:id/items/:itemId/advance` | cozinha avança um item |
| POST | `/orders/:id/send` | enviar pendentes à cozinha (devolve as comandas); confirma pedido do QR |
| POST | `/orders/:id/reject` | recusar pedido do QR ainda não enviado, com `reason` (salão) |
| POST | `/orders/:id/deliver` | entregar tudo o que está pronto |
| POST | `/orders/:id/advance` | atalho: envia pendentes ou avança todos os itens |
| GET | `/orders/:id/tickets` | comandas (`?batch=N`, `?format=text`) |
| GET | `/kitchen/queue` | fila da cozinha (`?sector=bar&includeReady=false`) |
| POST | `/orders/:id/close` | pagar pedido de balcão/delivery |
| POST | `/orders/:id/cancel` | cancelar com motivo |
| GET/POST | `/payables` | listar (`?status=vencida&category=...&from=&to=`; pagas: `&paidFrom=&paidTo=`) / criar |
| GET/PATCH | `/payables/:id` | ver / editar (só pendentes) |
| POST | `/payables/:id/pay` · `/cancel` | quitar (`{ method, paidAmountCents?, paidDate?, reference?, notes? }`) / cancelar (`{ reason }` obrigatório) |
| GET/POST | `/receivables` | listar / lançar manualmente |
| POST | `/receivables/:id/receive` · `/cancel` | dar baixa (`paymentMethod` = pago no caixa) / cancelar com `{ reason }` (cancelar: dono/gerente) |
| GET/POST | `/recurring-payables` | listar / criar conta recorrente |
| GET/PATCH | `/recurring-payables/:id` | ver / editar (reajuste, desativar) |
| POST | `/recurring-payables/generate` | gerar as contas a pagar do(s) mês(es) |
| GET/POST | `/payment-methods` | listar / criar forma de pagamento |
| GET/PATCH | `/payment-methods/:code` | ver / editar taxa, prazo, ativar/desativar |
| GET | `/cash/current` | caixa aberto e totais até agora |
| POST | `/cash/open` | abrir caixa com o troco inicial |
| POST | `/cash/withdrawals` · `/deposits` | sangria / suprimento |
| POST | `/cash/close` | fechar com o dinheiro contado |
| GET | `/cash/sessions` · `/cash/sessions/:id` | histórico de caixas |
| GET | `/reports/summary?from=&to=` | vendas (conta de mesa paga = 1 venda), financeiro e estoque baixo |
| GET | `/reports/products` · `/cmv` · `/sales-by-time` · `/waiters` · `/prep-times` · `/losses` | relatórios do período (`?from=&to=` ou `?all=true`) |
| GET | `/reports/period?all=true` | as datas do período (de quando até quando) |
| GET | `/reports/dre?month=AAAA-MM` | DRE simplificado |
| GET | `/reports/cash-flow?days=30` | fluxo de caixa projetado |
| GET/PUT | `/loyalty/settings` | ver / configurar a fidelidade |
| GET | `/loyalty/customers/:id` | cartão do cliente (carimbos e prêmios) |
| POST | `/orders/:id/redeem` | resgatar prêmio no pedido (preço zero) |

Erros voltam como `{ "error": "mensagem" }` com status 400 (dados inválidos, com `issues`),
401 (sem login ou token inválido/expirado), 403 (perfil sem permissão, ou cookie sem o
cabeçalho anti-CSRF), 404 (não encontrado),
409 (conflito de estado, ex.: pagar conta já paga) ou 500.

Nos exemplos abaixo, `$TOKEN` é o token de um usuário com permissão (ex.: `dono`).

### Exemplo: um atendimento na mesa 1

Antes de tudo, o caixa abre o turno (sem caixa aberto, nenhum pagamento é aceito):

```bash
curl -H "authorization: Bearer $TOKEN" -X POST localhost:3000/cash/open -H 'content-type: application/json' \
  -d '{"openingCents":20000}'
```

O seed já traz um turno de exemplo fechado (pedidos 1 e 2, conta 1), por isso os números abaixo
começam em 3. Primeiro pedido: 2 lasanhas, já enviadas à cozinha. A conta da mesa abre sozinha
e a resposta traz as comandas.

```bash
curl -H "authorization: Bearer $TOKEN" -X POST localhost:3000/orders -H 'content-type: application/json' \
  -d '{"type":"mesa","tableId":1,"send":true,"items":[{"productId":1,"quantity":2,"notes":"bem quente"}]}'
```

Comanda em texto, para imprimir:

```bash
curl -H "authorization: Bearer $TOKEN" "localhost:3000/orders/3/tickets?format=text"
```

Cozinha: em preparo → pronto → entregue (rode 3 vezes). A mesa continua ocupada.

```bash
curl -H "authorization: Bearer $TOKEN" -X POST localhost:3000/orders/3/advance
```

Os clientes pedem um refrigerante: o pedido 4 entra na mesma conta. Avance-o até entregue
também (4 vezes: a primeira envia à cozinha).

```bash
curl -H "authorization: Bearer $TOKEN" -X POST localhost:3000/orders -H 'content-type: application/json' \
  -d '{"type":"mesa","tableId":1,"items":[{"productId":4}]}'
```

Ver a conta da mesa, com os dois pedidos e o total:

```bash
curl -H "authorization: Bearer $TOKEN" localhost:3000/tables/1/bill
```

Pagar a conta (2 × 48,90 + 7,00 + 10% = R$ 115,28). Só aqui a mesa fica livre:

```bash
curl -H "authorization: Bearer $TOKEN" -X POST localhost:3000/bills/2/close -H 'content-type: application/json' \
  -d '{"payments":[{"method":"pix","amountCents":11528}]}'
```

```bash
curl -H "authorization: Bearer $TOKEN" localhost:3000/reports/summary
curl -H "authorization: Bearer $TOKEN" "localhost:3000/reports/dre?month=2026-12"
```

### Exemplo: pedido delivery

```bash
curl -H "authorization: Bearer $TOKEN" -X POST localhost:3000/orders -H 'content-type: application/json' \
  -d '{"type":"delivery","customerName":"Ana","customerPhone":"11999990000","deliveryAddress":"Rua das Flores, 10","deliveryFeeCents":800,"items":[{"productId":2}]}'
```

O delivery é pago no próprio pedido (use o `id` devolvido na criação; seguindo os exemplos
acima em um banco recém-criado pelo seed, é o pedido 5). R$ 45,90 + R$ 8,00 de entrega:

```bash
curl -H "authorization: Bearer $TOKEN" -X POST localhost:3000/orders/5/close -H 'content-type: application/json' \
  -d '{"payments":[{"method":"dinheiro","amountCents":5390}]}'
```

## Próximos passos

Veja [`docs/features-sugeridas.md`](docs/features-sugeridas.md) para ideias de funcionalidades
que costumam existir em sistemas de restaurante e ainda não estão aqui.

> Quando a estrutura do banco muda, a API se recusa a abrir um banco antigo e pede para rodar
> `npm run seed` de novo (ele recria o banco com a estrutura nova e os dados de exemplo).
