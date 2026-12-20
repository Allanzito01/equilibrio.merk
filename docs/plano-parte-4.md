# Decisões + Contrato técnico — Parte 4 (link compartilhado da lista)

> Plano do líder (Maestro), 20/12/2026. O dono delegou as decisões ("faça tudo na sua sugestão… me pergunte
> apenas coisas muito importantes"; "não precisa me perguntar").
> A parte segue o que **já está publicado** nos textos legais:
> - Termos §6;
> - Política §2.3 e a tabela de retenção;
> - Avisos §5 `aviso-comprador-link`.

> Nada aqui pode contrariar esses textos. Se algo precisar mudar, o líder avisa o dono antes.
> Padrões herdados: [`plano-parte-2.md`](plano-parte-2.md), [`plano-parte-3.md`](plano-parte-3.md), [`security.md`](security.md).

## O que os textos legais já prometem (obrigatório)
- **Quem recebe o link:**
  - pode **ver e alterar** a lista: marcar itens, colocar preços, mudar quantidades, incluir itens e mandar itens para a lixeira;
  - **não precisa ter conta**;
  - informa um apelido opcional;
  - precisa confirmar que tem 18 anos ou mais e aceitar os Termos e a Política.
- As alterações feitas pelo link ficam **marcadas como feitas pelo comprador**, e o dono da lista **vê na hora**. Itens apagados vão para a lixeira do dono.
- **Validade:** o link vale **7 dias ou até a compra ser finalizada**, o que vier primeiro. O dono pode **cancelar na hora** e gerar outro.
- **Código:** é longo e aleatório. Do código guardamos só o **hash** (o código inteiro nunca fica no banco), a validade e a situação (ativo, cancelado ou expirado).
- **Dados de quem recebe:** apelido opcional, uma sessão temporária anônima e as alterações feitas.
- **Exclusão:** excluir a conta apaga os links. O "Fale com o administrador" funciona na tela do link.

## Decisões do líder
- **D1, um link ativo por lista.** Gerar um novo cancela o anterior. Só o dono da lista gera, vê e cancela.
- **D2, código:**
  - 32 bytes aleatórios (CSPRNG) em base64url, com 43 caracteres. O banco guarda `sha256(código)`.
  - O código vai no **fragmento** da URL: `/compartilhada#c=<código>`. O fragmento não chega a servidor, log nem cabeçalho `Referer`.
  - A tela da lista compartilhada usa `Referrer-Policy: no-referrer` e não carrega nada de terceiros.
- **D3, sessão anônima:**
  1. Ao abrir o link e tocar em "Continuar", com o aviso, o apelido e a confirmação de 18+, o servidor cria uma **sessão de comprador**.
  2. A sessão é um token aleatório de 32 bytes, guardado só como hash, com validade igual à do link. Ela fica no `localStorage` do aparelho, numa chave própria, separada da conta.
  3. Se o link for cancelado, expirar ou a compra for finalizada, todas as sessões morrem na hora.
  4. Cada link aceita no máximo **5 sessões**; a 6ª recebe "Este link já foi aberto em muitos aparelhos".
- **D4, o que o comprador pode fazer:**
  - **Pode:** `item.create` (na lista do link; sublista só se for dessa lista), `item.update` (`checked`, `priceCents`, `quantity`, `unit`, `name`, `sectionId` da mesma lista) e `item.delete` (lixeira).
  - **Não pode:** renomear ou apagar a lista, mudar o limite ou o mercado, mexer em sublistas, restaurar, esvaziar a lixeira, finalizar, ver os mercados, o último preço ou a comparação do dono, nem ver outras listas.
- **D5, o que o comprador vê:**
  - nome da lista, sublistas, itens (sem os que estão na lixeira), total do carrinho, estimativa só com os preços digitados e a barra do limite (para ajudar a não estourar o orçamento);
  - o nome do mercado da lista, se houver;
  - **nunca** histórico, mercados ou último preço (é o histórico particular do dono).
- **D6, marca do comprador:**
  - Item criado ou alterado pelo link guarda `shopper_session_id` (null quando a sessão some) e `shopper_nickname` (retrato do apelido no momento, até 30 caracteres, ou null).
  - O dono vê no item "alterado por <apelido>" ou "alterado pelo comprador".
  - Quando o dono altera o item, a marca sai.
  - A marca não vai para o retrato da compra no histórico.
- **D7, "vê na hora":** com a tela da lista aberta e um link ativo, o app do dono **busca as mudanças a cada 10 s**. Do lado do comprador, também a cada 10 s. Não usamos Realtime nesta parte, para não abrir mais uma superfície de RLS.
- **D8, finalizar:**
  - Só o dono finaliza.
  - O comprador vê o aviso "Quando terminar, avise quem enviou a lista para finalizar a compra".
  - Finalizar, com reaproveitar ou encerrar, **expira o link na hora**.
  - Os preços digitados pelo comprador viram "preços pagos" do dono no finalize, como os do próprio dono.
- **D9, sem internet:**
  - o comprador tem a mesma fila do app do dono: cache e fila no aparelho, presos à **sessão**, com as mesmas regras de reenvio e descarte (QA-17/26/28);
  - se a sessão morrer, a fila é apagada com o aviso "O link foi cancelado ou expirou";
  - o dono continua com a fila dele.
- **D10, limites:**
  - abrir o link: no máximo 20 tentativas por IP (hash) a cada 10 minutos, com resposta igual para código inexistente, cancelado ou expirado ("Este link não vale mais"). **Sem freio global** (QA-37, decisão do líder, 0018): um teto de códigos inválidos no sistema todo deixava 2 conexões desligarem a abertura de links para todo mundo, sem fim. O código de 256 bits já torna o chute inviável;
  - ops do comprador: 60 lotes por minuto por sessão, com os mesmos tetos de linhas, itens e lista da Parte 2;
  - o dono gera no máximo 20 links por dia.
- **D11, retenção:**
  - uma rotina diária (pg_cron) apaga links e sessões **24 h depois** de cancelados ou expirados;
  - itens marcados perdem `shopper_nickname`, mas a marca "alterado pelo comprador" fica pela flag `shopper_marked`;
  - o export do dono traz os links (validade, situação e quantas sessões), sem hash e sem token.
- **D12, admin:** não vê links, sessões nem listas compartilhadas (mesma regra das listas).

## Modelo de dados (migration 0017+)
- `share_links`:
  - id uuid, owner_id → profiles cascade, list_id → shopping_lists cascade;
  - token_hash bytea unique, expires_at, status (`active`/`cancelled`/`expired`), created_at, cancelled_at, expired_at;
  - índice parcial único `(list_id) where status='active'`.
- `share_sessions`:
  - id uuid, link_id → share_links cascade;
  - session_hash bytea unique, nickname text null (1–30, limpo como os nomes), created_at, last_seen_at.
- `list_items`: + `shopper_session_id uuid null → share_sessions on delete set null`, `shopper_nickname text null` e `shopper_marked bool default false`. O guard impede o cliente dono de gravar `shopper_*`, exceto zerar a marca ao editar.
- **RLS:**
  - o dono lê os próprios `share_links` (sem `token_hash` na coluna exposta: use uma view ou grants por coluna) e nada de `share_sessions` além da contagem e dos apelidos pela RPC;
  - `anon`/`authenticated` não têm acesso direto ao lado do comprador.

## Superfícies (contrato)
**Dono, pela RPC `apply_list_ops`:**
- `share.create {id, listId}` gera o link. O **código** é gerado no servidor e devolvido **uma única vez** na resposta (`applied` + `shareCode`). Não é idempotente no código: repetir gera outro e cancela o anterior. Como envolve rede, **não entra na fila offline**: só funciona com internet.
- `share.cancel {listId}`.
- Leitura: `share_status(list_id)` devolve validade, situação, quantidade de sessões e apelidos (SECURITY INVOKER).

**Comprador, por Edge Function `share`** (mesmo roteador das funções da Parte 1, `verify_jwt=false`, com CORS e rate limit da Parte 1):
- `share.open {code, nickname?, accept18: true, acceptTerms: true}` → `{sessionToken, expiresAt}`. Erro genérico igual para código inválido, cancelado ou expirado.
- `share.read {sessionToken}` → `{list: {name, limitCents, marketName}, sections, items, expiresAt}`.
- `share.ops {sessionToken, ops}` → mesmo envelope da `apply_list_ops` (`{ok, applied}` / `{ok:false, error:{code, message, opIndex}}`), com os mesmos códigos de erro, mais `share_expired`.
- `share.leave {sessionToken}` apaga a própria sessão.
- **Implementação:**
  - a função chama `app_private.apply_shared_ops(session_hash, ops)`, SECURITY DEFINER e `search_path=''`;
  - ela resolve sessão → link → lista, recusa se não estiver ativo e permite **só** as ops do D4 na lista do link;
  - grava as marcas do D6 e usa o mesmo marcador do `list_guard`.
- **Execução:** só `service_role` executa; o comprador nunca recebe JWT do Supabase.

## Front (Parte 4)
- **Dono:**
  - na tela da lista, o botão "Compartilhar" abre um painel: gerar link, "Copiar link", "Enviar…" (`navigator.share`), validade, "Cancelar link" e a lista de aparelhos/apelidos;
  - aviso de que "quem tiver o link pode ver e alterar esta lista";
  - marca "alterado por …" nos itens;
  - atualização a cada 10 s com o link ativo.
- **Comprador:**
  - rota `/compartilhada` sem login;
  - lê o código do fragmento e **apaga o fragmento da barra** (`history.replaceState`) logo depois de ler;
  - mostra o aviso `aviso-comprador-link`, o apelido opcional e a confirmação de 18+;
  - tela da lista enxuta, com os mesmos componentes: marcar, preço, quantidade, adicionar, mandar para a lixeira;
  - "Fale com o administrador";
  - mensagens claras de expirado ou cancelado;
  - fila offline própria.
- **Mock:** as mesmas regras e superfícies. Na conta "ana", inclua um link de exemplo com um apelido, para o dono ver as marcas.
- AA, mobile-first, uma mão, modo escuro e o mesmo design system.

## Ordem
1. **Banco + Edge Function** (Dev Banco): 0017, handler `share` e testes de isolamento e abuso; `docs/api.md` e `docs/security.md` §7.
2. **App** (Dev App): começa depois do banco.
3. **QA Segurança:** revisão adversarial pesada. É a primeira superfície pública que escreve dados. Atacar força bruta do código, vazamento pelo `Referer`, troca de lista pelo comprador, ops proibidas, sessão depois de cancelar, isolamento, limites e XSS pelo apelido.
4. Correções, re-verificação e **v0.9.0 (Parte 4 concluída)**.
