# Design system — equilibrio.merk

Capturas da tela-exemplo (`/exemplo`, largura de celular 390px), para aprovação do dono:

- `exemplo-claro.png` — tema claro
- `exemplo-escuro.png` — tema escuro (automático, segue o celular)

Para regerar: `npm --prefix app run screenshots`.

## Princípios

- **Mobile-first, uso com uma mão**: botões e linhas de toque com pelo menos **48px**; ações
  principais em largura total.
- **Letra grande e ajustável**: base **17px** (`html { font-size: 106.25% }`), tudo em `rem`,
  acompanha o tamanho de letra escolhido no celular.
- **Contraste WCAG AA** conferido por teste automático (`src/styles/tokens.test.ts`) nos dois temas:
  texto ≥ 4,5:1, bordas de campo/gráficos ≥ 3:1.
- **Cor nunca é a única pista**: o nível do limite aparece em texto ("82% do limite — perto do
  limite") e com ícone diferente para cada faixa.
- **Leitor de tela**: rótulos ligados aos campos, erros com `aria-describedby`, avisos com
  `role="status"`/`role="alert"`, link "Pular para o conteúdo".
- **Movimento reduzido** respeitado (`prefers-reduced-motion`).

## Cores

| Uso | Claro | Escuro |
| --- | --- | --- |
| Marca (verde-base) | `#1f8a4c` | `#4cc77f` |
| Botão principal / cabeçalho (texto branco) | `#17703c` | `#4cc77f` (texto `#06210f`) |
| Fundo / cartão | `#f4f7f5` / `#ffffff` | `#0e1411` / `#17201b` |
| Texto / secundário | `#13201a` / `#4a5a52` | `#e7efe9` / `#a9b8af` |
| Limite: verde · amarelo · vermelho | `#1f8a4c` · `#8a6400` · `#b42318` | `#4cc77f` · `#e0b02a` · `#ff7b6b` |

Por que dois verdes: `#1f8a4c` com texto branco dá **4,4:1** (abaixo dos 4,5 exigidos para texto
normal). Ele continua sendo a cor da marca (ícone, barra, bordas, foco); onde há texto branco em cima
usamos o tom `#17703c` (6,1:1).

Faixas do limite (provisórias, a Parte 2 pode ajustar): < 80% verde, 80–99% amarelo, ≥ 100% vermelho.

## Componentes base (`app/src/components`)

Botão (principal, secundário, discreto, perigo; estado "carregando"), Campo (rótulo, dica, erro,
"Mostrar/Ocultar" senha), Caixa de seleção (linha inteira tocável), Aviso (info, sucesso, atenção,
erro), Cabeçalho (título + voltar + ações), Rodapé fixo de total, Rodapé de crédito, PageLayout.

## Rodapé de crédito (pedido do dono)

Cópia visual do rodapé do Descomplica.tech: fundo `rgba(11,17,32,.8)` com desfoque, texto 13px
`rgba(170,174,184,1)`, selo de versão verde, coração SVG `#eb5757` pulsando (parado com movimento
reduzido), link "AllanZito" para o LinkedIn em nova aba. Fica escuro nos dois temas e, no celular,
em coluna. O total da compra fica logo acima dele, ambos grudados no fim da tela, sem esconder
conteúdo (o "dock" está no fluxo da página: ao rolar até o fim tudo aparece).

**Acessibilidade (decisão do dono, B1 — 19/12):** o cinza original (`rgba(130,134,144,.8)`, ~2,4:1)
foi trocado por `rgba(170,174,184,1)`: **4,75:1** no tema claro e **8,5:1** no escuro. O ".merk" do
crédito, que no original era branco com opacidade .3 (~2:1, acusado pelo axe), usa o mesmo cinza.
Conferido em `src/styles/credit-footer.test.ts` e no E2E de acessibilidade.

## Telas da Parte 1 (capturas 390px em `p1/`)

Geradas com dados simulados (`npm --prefix app run screenshots`):

| Arquivo | Tela |
| --- | --- |
| `01-entrar-aviso-cookies.png` | Entrar + aviso de armazenamento essencial (primeira visita) |
| `02-registrar.png` / `03-registrar-erros.png` | Registre-se: aviso 18+, regras da senha, 3 caixas desmarcadas; erros de cada campo |
| `04-aguardando-aprovacao.png` | Cadastro aguardando aprovação |
| `05-fale-conosco.png` | Fale com o administrador (sem login) |
| `06-termos.png` | Termos de Uso (texto de `docs/legal`) |
| `07-troca-obrigatoria.png` | Troca obrigatória da senha provisória |
| `08-inicio.png` / `09-minha-conta-excluir.png` | Início logado; Minha conta com a confirmação de exclusão aberta |
| `10-admin-usuarios.png` / `11-admin-senha-provisoria.png` | Painel: usuários; senha provisória mostrada uma vez, com "Copiar" |
| `12-admin-seguranca.png` / `13-admin-seguranca-escuro.png` | Histórico de segurança com falha na conta admin em destaque (claro/escuro) |
| `14-admin-mensagens.png` | Mensagens recebidas, com resposta |
| `15-admin-excluir-conta.png` / `16-admin-recusar-cadastro.png` | Excluir conta / recusar cadastro (QA-05): botão vermelho discreto e confirmação que avisa que apaga tudo e não dá para desfazer |

Padrões novos: abas (WAI-ARIA, setas/Home/End; rótulo sobre o contador para caberem em 360px),
selos de status (texto + cor, nunca só cor), confirmação em linha para ações perigosas, bloco de
segredo com botão copiar, aviso de cookies no "dock" acima do total/crédito.
