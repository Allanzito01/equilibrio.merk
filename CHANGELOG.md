# Diário de versões

Todas as mudanças relevantes do equilibrio.merk ficam registradas aqui.
A versão oficial do sistema vem do campo `version` do `package.json` da raiz
e aparece no rodapé de todas as telas (formato "V 0.1.0").

## V 1.5.0 — 26/12/2026 — Arrastar para excluir ou marcar em falta

- **Arrastar o item para a esquerda** mostra dois botões: 🗑️ **Excluir** (com
  "Desfazer" por 5 segundos; o item vai para a lixeira de 30 dias) e **Não tem no
  mercado**.
- **Em falta:** o item fica cinza e riscado, vai para o fim da lista e não soma no
  total. Arrastar de novo e tocar em "Tem sim" desfaz.
- **Extrato:** os itens em falta aparecem em "NÃO ENCONTRADOS", sem valor.
- Quem não usa o gesto encontra as mesmas ações no botão ⋯ do item.

## V 1.4.0 — 26/12/2026 — Tema claro ou escuro

- **Aparência:** em Minha conta (e na tela de entrada) você escolhe o tema:
  **Automático** (igual ao celular), **Claro** ou **Escuro**. Fica salvo no aparelho
  e já abre no tema certo, sem piscar.
- Por baixo: o banco já aceita marcar item como **em falta** (a tela chega na próxima versão).

## V 1.3.1 — 25/12/2026 — Centavos no preço por voz

- **Preço falado:** "15,50", "15.50", "quinze e cinquenta", "15 reais e 50
  centavos", "12 e 5", "80 centavos"… agora entram com os centavos certos
  (antes ficava só 15).

## V 1.3.0 — 25/12/2026 — Grupos automáticos e aviso de atualização

- **Grupos automáticos:** ao adicionar um item, o app já põe na sublista certa
  (sabão em pó → Limpeza, pão → Padaria, queijo → Frios…) e **aprende** com o seu
  uso quando você move um item. Dá para desligar nos ajustes da lista.
- **Aviso de atualização:** quando sair uma versão nova aparece "Nova versão
  disponível"; o OK recarrega tudo (como o Ctrl+F5), sem apagar login nem listas.
- **App instalado:** botões "Verificar atualizações" e "Recarregar o app" em
  Minha conta e na tela de entrada; o app confere se há versão nova ao abrir.

## V 1.2.0 — 25/12/2026 — Compra no mercado e extrato de cupom

- **Editar no mercado:** o formulário cabe na tela do celular, o cursor já vai
  para o preço e dá para **falar o valor** no microfone ("doze e noventa").
- **"Marcar como pego?"** aparece depois de pôr o preço num item.
- **Pegos no fim:** o que falta pegar fica sempre em cima, também dentro de cada
  sublista.
- **Extrato com cara de cupom de mercado** (impressora térmica), com botão
  **Compartilhar** (WhatsApp e outros apps) e **"Ver extrato"** nas compras antigas.
- Banco preparado para os grupos automáticos (próxima versão).

## V 1.1.1 — 21/12/2026 — Segurança das chaves

- **Segurança:** as funções do servidor passam a usar as chaves novas do
  Supabase, e as chaves antigas foram desligadas. Nada muda para quem usa.

## V 1.1.0 — 21/12/2026 — Contatos e botão Instalar

- **Contatos no rodapé:** ícones do WhatsApp, do GitHub e do LinkedIn ao lado
  do nome do desenvolvedor.
- **Botão "Instalar app":** no Android/Chrome instala com um toque; no iPhone
  mostra o caminho (Compartilhar → Adicionar à Tela de Início). Some quando o
  app já está instalado.

## V 1.0.1 — 21/12/2026 — Logo novo

- **Logo novo:** uma sacola de compras com o "e" de equilibrio. Aparece na
  tela de entrada, no ícone da aba do navegador e no ícone do app no celular
  (se o app já estava instalado, o celular pode demorar a trocar o ícone).

## V 1.0.0 — 20/12/2026 — As 6 partes concluídas

- **Parte 5 concluída: lista por voz.** Toque no microfone e fale os itens
  ("dois quilos de arroz, um pacote de café"); o app mostra um resumo para
  conferir e só adiciona quando você confirma, com "Desfazer" por 10
  segundos. O reconhecimento é do navegador ou do celular; nós não gravamos
  o áudio.
- Últimos ajustes da voz: uma pausa entre o nome e a quantidade não troca
  mais o item; números por extenso no nome ("Café três corações") e
  "pronto" no nome ("Feijão pronto") ficam como foram ditos.
- Com isso o sistema tem tudo o que foi planejado: base e segurança, contas,
  listas, mercados e preços, link compartilhado e voz.

## V 0.9.2 — 20/12/2026

- Voz entende melhor números: "1.500 gramas", "mil e quinhentos", "um quilo
  e 500 gramas" e "dúzia e meia". Pedaço sem nome aparece no resumo para
  você completar, em vez de sumir.
- "Desfazer" tira só o que a voz somou, sem apagar o que você mudou depois.
- "Pronto", "é isso", "obrigado" e "tchau" não viram item.
- Melhorias para leitor de tela e teclado no aviso e no resumo da voz.

## V 0.9.1 — 20/12/2026

- **Lista por voz (em revisão):** botão de microfone ao lado de "Adicionar
  item", na sua lista e na de quem recebeu o link. Fale, por exemplo, "dois
  quilos de arroz e um pacote de café": o app separa os itens, mostra um
  resumo para você conferir e só adiciona quando você confirma. Dá para
  desfazer por 10 segundos. O reconhecimento é do navegador ou do celular;
  nós não gravamos o áudio.

## V 0.9.0 — 20/12/2026 — Parte 4 concluída

- **Link compartilhado da lista:** o dono gera um link (vale 7 dias ou até
  finalizar a compra) e quem recebe vê e altera a lista sem criar conta, com
  apelido opcional. As alterações aparecem marcadas para o dono, que pode
  cancelar o link a qualquer momento.
- Revisão de segurança concluída e liberada; último ajuste: abrir um segundo
  link troca a tela na hora, e o aviso de alteração não confirmada ficou
  mais preciso.

## V 0.8.4 — 20/12/2026

- Link compartilhado: aberto com "/" a mais no endereço, o código também
  sai da barra do navegador; quem recebe o link é avisado (e o app tenta
  enviar antes) quando alterações não enviadas seriam descartadas; o modo de
  teste segue o servidor real em mais casos.

## V 0.8.3 — 20/12/2026

- Correções da revisão de segurança do servidor do link compartilhado: sem o
  freio geral que deixava um atacante travar todos os links; links ativos
  são cancelados quando a conta é bloqueada ou recebe senha nova; nomes não
  aceitam caracteres que "viram" o texto; caractere estranho não trava o
  envio de quem recebeu o link.

## V 0.8.2 — 20/12/2026

- Parte 4, telas: botão "Compartilhar" na lista (gerar, copiar, enviar e
  cancelar o link; ver quem abriu); tela de quem recebe o link, sem conta,
  com aviso, apelido opcional e confirmação de 18 anos; marca "alterado por"
  nos itens; atualização a cada 10 segundos.

## V 0.8.1 — 20/12/2026

- Parte 4, banco e servidor: link compartilhado da lista (código guardado só
  como impressão digital, sessão anônima de quem recebe, só as ações
  permitidas e só na lista do link, validade de 7 dias ou até finalizar).
  As telas vêm na próxima versão.

## V 0.8.0 — 20/12/2026 — Parte 3 concluída

- **Parte 3 (mercados, último preço e comparação) concluída e liberada pela
  revisão de segurança.** Meus mercados; mercado de cada lista, confirmado
  ao finalizar; último preço pago do item com "Usar" (e "Usar em kg/L");
  estimativa da lista com os últimos preços; tela "Comparar mercados";
  sugestões de itens já comprados. Tudo só com o histórico da própria pessoa,
  sem inteligência artificial externa.

## V 0.7.5 — 20/12/2026

- "Usar" o último preço em item de gramas ou ml não arredonda mais errado:
  quando o preço não cabe exato, aparece "Usar em kg" (ou "Usar em L"),
  que troca a unidade e converte a quantidade, avisando a troca.
- Modo de teste (simulado) segue o banco real em mais detalhes.

## V 0.7.4 — 20/12/2026

- Correções da revisão de segurança do banco da Parte 3: apagar um mercado
  muito usado fica rápido; caracteres invisíveis colados no nome não impedem
  reconhecer o mesmo produto; espaços especiais são tratados igual em
  qualquer servidor.

## V 0.7.3 — 20/12/2026

- Parte 3, telas: "Meus mercados"; mercado de cada lista (confirmado ao
  finalizar); "Último preço" do item com o botão "Usar"; estimativa da lista
  usa os últimos preços quando o item não tem preço; tela "Comparar mercados";
  sugestões de itens já comprados ao digitar. Tudo só com o seu histórico.

## V 0.7.2 — 20/12/2026

- Parte 3, banco: mercados de cada pessoa, preços pagos guardados ao
  finalizar a compra, consulta do último preço e sugestões de itens já
  comprados. As telas vêm na próxima versão.

## V 0.7.1 — 20/12/2026

- Ao adicionar um item, já dá para escolher a quantidade e a unidade (a
  quantidade volta para 1 e a unidade fica a última usada). O botão
  "Editar" continua igual.

## V 0.7.0 — 20/12/2026 — Parte 2 concluída

- **Parte 2 (listas de compras) concluída e liberada pela revisão de
  segurança.** Listas com sublistas, itens com quantidade, unidade e preço,
  total do carrinho e limite de gasto, finalizar compra com histórico,
  lixeira de 30 dias, exportar e uso sem internet.
- Últimos ajustes: um defeito no servidor não apaga mais as alterações
  guardadas sem internet (o app espera e tenta de novo); "Sair" tenta enviar
  as alterações antes de sair e só avisa "sem internet" quando for verdade.

## V 0.6.2 — 20/12/2026

- Correções da re-verificação de segurança da Parte 2: um caractere invisível
  colado no nome não trava mais o envio das alterações feitas sem internet;
  alterações guardadas no aparelho ficam presas à conta (não ao nome de
  usuário) e expiram em 30 dias; marcar itens bem rápido não mostra mais
  "Envio atrasado" (o app agrupa os toques).

## V 0.6.1 — 20/12/2026

- Correções da revisão de segurança da Parte 2: todos os itens aparecem mesmo
  em contas com muitas listas; alterações feitas sem internet não se perdem
  em erros de conexão ou sessão vencida (o app guarda e tenta de novo); o
  aparelho é limpo quando a sessão termina sozinha; "Sair" avisa de
  alterações ainda não enviadas.
- Proteção contra abuso: limite de alterações por envio e de envios por
  minuto; até 100 listas e 5.000 itens por conta (contando a lixeira).
- Trava extra no banco para funções futuras.

## V 0.6.0 — 20/12/2026

- Parte 2, telas das listas: "Minhas listas" (criar, renomear, limite de
  gasto, apagar), tela da lista com sublistas, itens com quantidade, unidade e
  preço, caixa grande para marcar, total do carrinho com barra verde/amarela/
  vermelha e estimativa; "Finalizar compra" (reaproveitar ou encerrar a lista);
  lixeira de 30 dias; histórico de compras.
- Funciona sem internet: as alterações ficam guardadas no aparelho e são
  enviadas sozinhas quando a conexão volta. Ao sair da conta, tudo é apagado
  do aparelho.
- Revisão de segurança da Parte 2 em andamento.

## V 0.5.0 — 19/12/2026

- Parte 2 começou: o banco de dados das listas está pronto (listas, sublistas,
  itens com quantidade/unidade/preço, histórico de compras, lixeira de 30 dias
  com limpeza automática). Só o dono vê as próprias listas; o administrador
  não tem acesso nenhum. "Baixar meus dados" passa a incluir listas e compras.
  As telas chegam na próxima versão.
- Política de Privacidade: duas linhas novas na tabela de quanto tempo os dados
  ficam guardados (lixeira: 30 dias; histórico: enquanto a conta existir). Só
  esclarece; a versão 1.1 se mantém.

## V 0.4.1 — 19/12/2026

- Modo de teste (só no computador de desenvolvimento, nunca no sistema de
  verdade): os registros de mentira do histórico de segurança aparecem com o
  selo "Exemplo" e não disparam o alerta da conta admin; as telas de entrar e
  de criar conta ganharam o botão "Zerar dados de teste", que volta as contas
  de teste ao original.

## V 0.4.0 — 19/12/2026

- **Parte 1 concluída** (entrada e controle): cadastro com aprovação, login
  protegido, painel do administrador, minha conta, "Fale com o administrador",
  aviso de cookies, Termos e Política v1.1. Duas revisões de segurança com todos
  os achados corrigidos; o "Fale com o administrador" de quem está logado não
  pode mais ser bloqueado por mensagens anônimas em massa.

## V 0.3.4 — 19/12/2026

- Mensagens do "Fale com o administrador" apagadas 6 meses após a última
  conversa (Política atualizada). Correção de um teste que ainda esperava os
  Termos 1.0. Segunda revisão de segurança concluída: todos os achados
  corrigidos, exceto o verificador anti-robô (decisão do dono) e os dados do
  dono nos textos legais (preenchidos na publicação).

## V 0.3.3 — 19/12/2026

- Correções de segurança no servidor: senha provisória não dá acesso aos dados
  até ser trocada; endereço de internet confiável e limite geral contra robôs;
  recusar/excluir conta pelo administrador; cadastros não aprovados em 30 dias
  são apagados; registros técnicos do login apagados em até 7 dias; proteção
  contra trancar a conta do administrador.
- Termos de Uso, Política de Privacidade e avisos v1.1, coerentes com o sistema.

## V 0.3.2 — 19/12/2026

- Painel do administrador: botões "Recusar cadastro" e "Excluir conta", com
  confirmação. Regras do site travadas no endereço exato do banco de dados.
  Verificador anti-robô preparado (desligado, aguardando decisão do dono).

## V 0.3.1 — 19/12/2026

- Revisão de segurança das Partes 0 e 1 com testes de "invasão" automáticos
  (98 verificações). Achados registrados em docs/reviews/p0-p1.md e em correção.

## V 0.3.0 — 19/12/2026

- Telas da Parte 1: entrar, criar conta (aviso de 18+ e as 3 declarações),
  aguardando aprovação, troca obrigatória de senha, minha conta (trocar senha,
  baixar meus dados, excluir conta), painel do administrador (usuários,
  segurança e mensagens), "Fale com o administrador", aviso de cookies e as
  páginas dos Termos e da Política. Rodapé de crédito com letras mais legíveis.
  209 testes automáticos das telas.

## V 0.2.0 — 19/12/2026

- Parte do servidor do cadastro e do login: cadastro que nasce aguardando
  aprovação, login com bloqueio após 5 senhas erradas, mesma resposta para
  usuário inexistente e senha errada, ações do painel do administrador
  (ativar, desativar derrubando as sessões na hora, senha provisória, histórico
  de segurança, mensagens), minha conta (trocar senha, baixar meus dados,
  excluir conta) e "Fale com o administrador". 34 grupos de testes automáticos.

## V 0.1.0 — 19/12/2026

Primeira versão em construção (ainda não publicada).

- Textos legais v1.0: Termos de Uso (sistema gratuito, sem dados pessoais),
  Política de Privacidade e avisos do app.
- Fundação do banco de dados: contas, histórico de segurança, controle de
  tentativas de senha, mensagens ao administrador, regras de acesso fechadas por
  padrão e rotinas automáticas (desativar contas paradas há 3 meses, limpar
  histórico com mais de 6 meses). 85 testes automáticos.
- Base do aplicativo (instalável pelo navegador), visual com modo escuro,
  rodapé "Desenvolvido com ❤ por AllanZito" com a versão, e tela de exemplo
  do visual para aprovação do dono. 119 testes automáticos.
