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
`rgba(130,134,144,.8)`, selo de versão verde, coração SVG `#eb5757` pulsando (parado com movimento
reduzido), link "AllanZito" para o LinkedIn em nova aba. Fica escuro nos dois temas e, no celular,
em coluna. O total da compra fica logo acima dele, ambos grudados no fim da tela, sem esconder
conteúdo (o "dock" está no fluxo da página: ao rolar até o fim tudo aparece).

**Atenção (acessibilidade):** copiado à risca, o texto cinza do crédito fica abaixo do AA:
cerca de **2,4:1** sobre o tema claro e **3,7:1** sobre o escuro (o exigido seria 4,5:1). Por ser
pedido explícito do dono, ficou idêntico ao original e fora do teste de contraste. Sugestão, se o
dono quiser: texto `rgba(170,174,184,1)` → acima de 4,5:1 sem mudar o visual de forma perceptível.
