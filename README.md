# equilibrio.merk

Lista de compras que ajuda a fechar a conta no mercado. É um aplicativo web instalável (PWA): abre no navegador e pode ir para a tela inicial do celular. Funciona sem internet.

O que ele faz:

- **Listas:** crie listas com sublistas e itens. Cada item pode ter quantidade, unidade e preço, e o total do carrinho aparece na hora. Há uma lixeira de 30 dias e o histórico das compras.
- **Mercados e preços:** o app guarda o último preço pago e compara o total da lista entre mercados.
- **Link compartilhado:** outra pessoa faz a compra pela sua lista, sem criar conta. O link vale 7 dias.
- **Lista por voz:** fale "dois quilos de arroz e um pacote de café" e confira o resumo antes de adicionar. O reconhecimento de voz é feito pelo navegador; o app não grava áudio.

O sistema é gratuito e não pede dados pessoais. Veja `docs/legal/`.

## Tecnologia

- **Front:** `app/`, com React 18, TypeScript e Vite (PWA).
- **Back-end:** `supabase/`, com Supabase (Postgres com RLS, Edge Functions em Deno e pg_cron).
- **Testes:** Vitest e Playwright no app; node:test e PGlite no banco e em `qa/`.

## Rodar localmente (modo de teste, sem servidor)

O modo de teste guarda os dados só no navegador. Para rodá-lo:

```bash
npm ci --prefix app
npm --prefix app run dev
```

Em seguida, abra `http://localhost:5173`.

## Testes

```bash
npm ci --prefix app && npm ci --prefix supabase && npm ci --prefix qa
npm test
```

## Documentação

- `docs/security.md`: modelo de segurança e checklist de publicação.
- `docs/api.md`: contratos das funções e RPCs.
- `docs/frontend.md`: telas e decisões do app.
- `docs/reviews/`: revisões de segurança de cada parte.
- `CHANGELOG.md`: diário de versões.

Nenhum segredo fica no repositório. As chaves de produção vivem só nos *secrets* do Supabase e do Cloudflare.
