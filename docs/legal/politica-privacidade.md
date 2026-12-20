# Política de Privacidade — equilibrio.merk

**Versão:** 1.1 · **Data:** 19/12/2026

Esta Política explica, em linguagem simples, quais dados o **equilibrio.merk** guarda, por que guarda, por quanto tempo e quais são os seus direitos, de acordo com a **Lei Geral de Proteção de Dados (Lei nº 13.709/2018 — LGPD)**.

**Resumo:** o sistema é gratuito, **não pedimos dados pessoais** (nada de nome verdadeiro, e-mail, telefone, CPF ou endereço), **não gravamos áudio**, **não usamos rastreadores nem publicidade** e **não vendemos nem compartilhamos** seus dados para propaganda. Guardamos só o necessário para o aplicativo funcionar com segurança.

---

## 1. Quem é o responsável (controlador)

- **Controlador:** [NOME DO CONTROLADOR], pessoa física, que mantém o equilibrio.merk e atua como administrador do sistema.
- **Como falar com o controlador (canal de privacidade):**
  - botão **"Fale com o administrador"** no aplicativo (funciona com ou sem login, inclusive na tela do link compartilhado);
  - e-mail: **[E-MAIL DE CONTATO]**.

## 2. Quais dados guardamos e para quê

### 2.1 Conta de usuário

| Dado | Para quê |
|---|---|
| **Nome de usuário** que você inventa | Identificar sua conta no login. Recomendamos não usar seu nome verdadeiro. |
| **Senha protegida** | Entrar no sistema. A senha é guardada embaralhada (hash, algoritmo bcrypt): ninguém consegue lê-la, nem o administrador. |
| **Endereço técnico interno** criado a partir do nome de usuário (ex.: `usuario@users.equilibrio-merk.invalid`) | Exigência técnica do serviço de login. **Não é um e-mail real**, não recebe mensagens e não aparece para ninguém. |
| Situação da conta (aguardando aprovação, ativa ou desativada), tipo de conta (usuário ou administrador), motivo da desativação e aviso de troca obrigatória de senha | Controlar quem pode entrar. |
| Data de criação e **data do último acesso** | Mostrar ao administrador e desativar contas sem uso há 3 meses. |
| Data e versão dos **Termos aceitos**, data da **confirmação de 18 anos ou mais** e data da **declaração de responsabilidade** | Comprovar o seu aceite e as suas declarações de idade e de responsabilidade. |

### 2.2 Listas de compras

Listas, sublistas, itens, quantidades, unidades, preços, mercados que você cadastrar, compras finalizadas, histórico de alterações (inclusive quem alterou) e limite de gasto.

**Para quê:** fazer o aplicativo funcionar e calcular sugestões, estimativas de total, último preço pago e comparação entre mercados. Esses cálculos usam **só o seu próprio histórico**, dentro do sistema, **sem inteligência artificial externa**.

**Atenção:** uma lista de compras pode revelar hábitos de saúde, alimentação ou religião. Evite escrever informações que você não queira guardar. Essas informações são protegidas pelas regras de acesso descritas no item 8.

### 2.3 Link compartilhado e quem faz a compra pelo link

- Do link, guardamos só uma "impressão digital" embaralhada do código (hash), a data de validade e a situação (ativo, cancelado ou expirado). O código completo não fica guardado.
- De quem recebe o link: **apelido opcional** (se a pessoa digitar), uma sessão temporária anônima e as alterações que ela fizer na lista (marcadas como feitas pelo comprador).

### 2.4 Mensagens "Fale com o administrador"

Apelido opcional, texto da mensagem (até 2.000 caracteres), data, situação e resposta. **Para quê:** atender pedidos, dúvidas e o exercício dos seus direitos. Não escreva dados pessoais desnecessários na mensagem.

### 2.5 Registros de segurança

- **Registros de acesso e de segurança:** login certo ou errado, bloqueio por tentativas, cadastro, ativação, desativação, senha provisória, troca de senha, download de dados, exclusão de conta e desativação por inatividade, com data e hora.
- Nesses nossos registros, o **endereço IP** de onde veio o acesso é guardado **embaralhado** (hash com "sal"), não em texto aberto.
- **Para quê:** proteger as contas (limite de tentativas de senha, limite de cadastros por conexão, detecção de abuso) e atender exigências legais.
- **Por quanto tempo:** 6 meses, depois são apagados automaticamente. O prazo segue o art. 15 do **Marco Civil da Internet (Lei nº 12.965/2014)**.

**Registros técnicos do serviço de login (Supabase):** além dos nossos registros, o serviço de login que usamos (Supabase) guarda, nos registros técnicos dele, o **endereço IP e o tipo de navegador/aparelho** de cada sessão:

- na sessão aberta — uma rotina automática apaga esse IP e o navegador **todos os dias**; além disso, a sessão inteira é apagada quando você sai da conta, quando exclui a conta ou quando a conta é desativada (ao trocar a senha, as suas outras sessões são encerradas e apagadas);
- e nos registros internos de eventos de login do próprio serviço, por até **7 dias**, quando uma rotina automática os apaga. O provedor também mantém registros da própria plataforma (por exemplo, de acesso à rede) pelo prazo definido no plano dele.

Nesses registros técnicos o IP fica **em texto aberto** (não embaralhado). Eles são usados só para o funcionamento e a segurança do login.

### 2.6 Voz (opcional)

- O reconhecimento de voz é feito pelo **navegador ou pelo sistema do seu celular**, não por nós. No Chrome/Android, o áudio pode ser processado pelo **Google**; no Safari/iPhone, pela **Apple**, de acordo com as políticas dessas empresas.
- **Nós não gravamos nem recebemos o áudio.** Recebemos só o **texto reconhecido**, que vira item da lista.
- O microfone só liga quando você toca no botão de falar. No Firefox a voz não funciona; use a digitação.

### 2.7 O que NÃO guardamos

E-mail real, telefone, CPF, endereço, localização, foto, áudio, dados de cartão ou de pagamento. **Não usamos** ferramentas de estatística, rastreamento ou publicidade (como Google Analytics ou Facebook Pixel).

## 3. Bases legais (por que a lei permite)

| Tratamento | Base legal (LGPD) |
|---|---|
| Conta, login e listas | **Execução de contrato** — cumprir estes Termos de Uso que você aceitou (art. 7º, V) |
| Registros de segurança, bloqueio de tentativas e prevenção de abuso | **Legítimo interesse** em manter o sistema e as contas seguros (art. 7º, IX) |
| Guarda de registros de acesso por 6 meses | **Cumprimento de obrigação legal** (art. 7º, II — Marco Civil da Internet, art. 15) e exercício regular de direitos (art. 7º, VI) |
| Data e versão do aceite dos Termos e confirmação de idade | **Execução de contrato** e **exercício regular de direitos** (art. 7º, V e VI) |
| Mensagens ao administrador | **Execução de contrato** e atendimento aos direitos do titular (art. 7º, V) |

## 4. Com quem os dados são compartilhados (operadores)

Não vendemos, não alugamos e não compartilhamos dados para publicidade. Para o sistema funcionar, usamos estes fornecedores, que tratam os dados **em nosso nome** (operadores e suboperadores):

| Fornecedor | O que faz | Dados envolvidos |
|---|---|---|
| **Supabase** | Banco de dados e login. **Servidor na região de São Paulo (Brasil).** | Todos os dados descritos no item 2 |
| **Cloudflare** | Publica o aplicativo na internet com conexão segura (HTTPS) e proteção contra ataques | Dados técnicos da conexão (IP, navegador, páginas acessadas) |
| **Google / Apple** (só se você usar a voz) | Reconhecimento de voz do navegador/celular | Áudio da sua fala, tratado diretamente por essas empresas |

**Transferência internacional:** os dados ficam guardados no Brasil (São Paulo). Mesmo assim, como Supabase, Cloudflare, Google e Apple são empresas com operação global, dados técnicos de conexão, de suporte ou o áudio da voz podem ser processados fora do Brasil. Isso ocorre com as garantias contratuais oferecidas por esses fornecedores, conforme o art. 33 da LGPD.

Também podemos fornecer dados quando houver **ordem judicial** ou exigência legal.

## 5. O administrador não lê suas listas

- O painel do administrador mostra apenas: nome de usuário, situação da conta, data de criação, último acesso, registros de segurança e as mensagens enviadas pelo "Fale com o administrador". **O painel não mostra o conteúdo das listas.**
- As regras do banco de dados impedem que a conta de administrador do aplicativo leia as listas dos usuários.
- Como responsável técnico pelo banco de dados, o controlador teria acesso técnico ao servidor. **O controlador se compromete a não acessar o conteúdo das listas**, exceto se você pedir expressamente (por exemplo, para resolver um problema) ou se houver ordem judicial.

## 6. Por quanto tempo guardamos

| Dado | Tempo |
|---|---|
| Conta e listas | **Enquanto a conta existir.** Você pode apagar listas a qualquer momento. |
| Itens, sublistas e listas na lixeira | Apagados de vez **30 dias depois** de irem para a lixeira. Você pode esvaziar a lixeira antes. |
| Histórico de compras | **Enquanto a conta existir.** Você pode apagar cada compra. |
| Cadastro aguardando aprovação | Se não for aprovado em **30 dias**, é **excluído automaticamente**. Cadastro recusado pelo administrador é excluído na hora. |
| Conta excluída pelo administrador (por exemplo, de menor de 18 anos) | Apagada como na exclusão feita pelo próprio usuário (veja abaixo). |
| Conta desativada por 3 meses sem uso | Os dados **continuam guardados** até você pedir a reativação ou a exclusão. |
| Link compartilhado | Expira ao finalizar a compra ou em 7 dias. |
| Registros de segurança | **6 meses**, depois são apagados automaticamente. |
| Registros técnicos do serviço de login (IP e navegador) | Enquanto a sessão estiver aberta; IP e navegador da sessão apagados diariamente; no registro interno do serviço, até **7 dias**. |
| Mensagens ao administrador | **6 meses após a última atividade** (envio ou resposta, o que for mais recente), depois são apagadas automaticamente. Excluir a conta apaga as mensagens na hora. |
| Cópias de segurança (backup) | Dados apagados podem permanecer em cópias de segurança protegidas por até **[PRAZO DOS BACKUPS]**, até serem substituídas automaticamente. |

**Excluir a conta apaga tudo:** a conta, as listas, os mercados, os links e as mensagens. A exceção são os **registros de segurança**, que podem ser mantidos até completar 6 meses, apenas para cumprir a lei e proteger o sistema, sem o conteúdo das listas.

## 7. Seus direitos (art. 18 da LGPD) e como exercer

Você tem direito a:

1. **Confirmar** se tratamos seus dados;
2. **Acessar** seus dados;
3. **Corrigir** dados incompletos, inexatos ou desatualizados;
4. Pedir **anonimização, bloqueio ou eliminação** de dados desnecessários, excessivos ou tratados fora da lei;
5. **Portabilidade** dos seus dados;
6. **Eliminação** dos dados;
7. Saber **com quem** os dados são compartilhados;
8. Ser informado sobre a possibilidade de **não fornecer consentimento** e suas consequências, quando o consentimento for a base legal;
9. **Revogar o consentimento**, quando ele for a base legal;
10. **Se opor** a um tratamento que descumpra a lei;
11. **Reclamar** à Autoridade Nacional de Proteção de Dados (**ANPD**) — www.gov.br/anpd.

**Como exercer:**

- **Baixar meus dados:** em **Minha conta → Baixar meus dados**, você recebe na hora um arquivo (formato JSON) com os seus dados (acesso e portabilidade).
- **Excluir minha conta:** em **Minha conta → Excluir minha conta**, com confirmação da senha (eliminação).
- **Outros pedidos** (correção, informações, oposição etc.): botão **"Fale com o administrador"** ou e-mail **[E-MAIL DE CONTATO]**. Responderemos em até **15 dias**.

Como não pedimos e-mail nem documentos, poderemos pedir que você confirme o pedido estando logado na sua conta, para ter certeza de que é você.

## 8. Segurança

Adotamos medidas técnicas para proteger os dados, entre elas:

- conexão sempre com cadeado (**HTTPS**) e cabeçalhos de segurança no site;
- senhas guardadas embaralhadas (hash) e regras de senha forte (mínimo de 10 caracteres; 14 para o administrador; senhas comuns recusadas);
- **limitamos as tentativas de senha para dificultar invasões**: no aplicativo, depois de 5 tentativas erradas o login daquela conta fica bloqueado por 15 minutos, e também há limite de tentativas por conexão. Essa proteção dificulta, mas não impede por completo, quem tenta adivinhar senhas — por isso exigimos senhas fortes;
- **todo cadastro novo fica bloqueado** até a aprovação do administrador;
- **regras de acesso no banco de dados** em todas as tabelas: cada usuário só vê os próprios dados;
- desativar uma conta derruba o acesso na hora; trocar a senha encerra as outras sessões;
- código do link compartilhado longo e aleatório, guardado só como impressão digital (hash);
- registros de segurança para detectar abusos;
- testes automáticos e revisões de segurança a cada parte do sistema.

Nenhum sistema é 100% invulnerável. Se acontecer um incidente de segurança que possa trazer risco ou dano relevante, avisaremos os usuários afetados pelo aplicativo e a ANPD, conforme o art. 48 da LGPD.

## 9. Cookies e armazenamento no aparelho

Usamos apenas **armazenamento essencial** no seu navegador (cookies, armazenamento local e cache do aplicativo) para:

- manter você conectado;
- lembrar que você já viu o aviso de cookies;
- deixar o aplicativo funcionar sem internet e enviar as alterações quando a conexão voltar.

**Não usamos** cookies de rastreamento, estatística ou publicidade. Se você limpar os dados do navegador, sairá da conta e alterações feitas sem internet que ainda não foram enviadas podem ser perdidas.

## 10. Menores de idade

O equilibrio.merk é **somente para maiores de 18 anos**. Não coletamos dados de menores de propósito. Se soubermos que uma conta pertence a menor de 18 anos, o administrador exclui a conta e os dados dela. Se você souber de algum caso, avise pelo "Fale com o administrador".

## 11. Alterações desta Política

Podemos atualizar esta Política. A **versão e a data** ficam no topo. Mudanças importantes serão avisadas no aplicativo e, quando necessário, pediremos um novo aceite.

---

<!--
NOTA PARA O DONO (não visível ao usuário):
- Recomendação: antes de abrir o sistema ao público, peça para um(a) advogado(a) revisar esta Política e os Termos de Uso.
- Preencher antes de publicar: [NOME DO CONTROLADOR], [E-MAIL DE CONTATO] e [PRAZO DOS BACKUPS] (confirmar o prazo real de retenção das cópias de segurança no plano escolhido do Supabase/rotina própria).
- Pontos para o advogado olhar:
  1) Marco Civil art. 15 obriga "provedor de aplicações constituído como pessoa jurídica" com fins econômicos; o controlador é pessoa física e o serviço é gratuito. Mantivemos a guarda por 6 meses como boa prática/legítimo interesse; confirmar se a base "obrigação legal" se aplica.
  2) O IP é guardado só como hash com sal; confirmar se isso atende a finalidade de registro de acesso (um hash não permite identificar o IP original sem o sal).
  3) Transferência internacional (art. 33): Cloudflare (rede global), Supabase Inc. (EUA, suporte/logs da plataforma) e Google/Apple (voz). Confirmar a cláusula adequada.
  4) Os próprios fornecedores (Supabase/Cloudflare) mantêm logs técnicos com IP por prazos definidos por eles.
- Itens 2.2, 2.3, 2.6 e o armazenamento offline (item 9) descrevem funções das Partes 2 a 5. Conferir este texto quando cada parte for entregue.
- Item 6 (exclusão): a implementação da exclusão de conta precisa realmente apagar listas, mercados, links e mensagens, mantendo apenas o audit_log até 6 meses. Se mudar, ajustar aqui.
- v1.1 (correções QA-01, QA-04, QA-05, QA-09 de docs/reviews/p0-p1.md): prazo (preenchido pelo líder: 7 dias, rotina job_scrub_auth_data, docs/security.md §4.3) = em que o Supabase/rotina própria mantém auth.audit_log_entries (IP em claro); deve vir de docs/security.md (card do Banco). Exclusão/recusa pelo admin e exclusão automática de pendentes em 30 dias dependem do card de correções do Banco (QA-05).
- v1.1, ajuste de 19/12/2026 (sem nova versão do documento): item 6, "Mensagens ao administrador: 6 meses após a última atividade" (rotina job_purge_old_messages, migration 0009). Antes dizia "enquanto forem necessárias para o atendimento".
- v1.1, ajuste de 19/12/2026 (sem nova versão do documento): item 6, linhas de retenção da lixeira ("Itens, sublistas e listas na lixeira: apagados de vez 30 dias depois", rotina job_purge_list_trash, migration 0012) e do histórico de compras ("Histórico de compras: enquanto a conta existir. Você pode apagar cada compra"). Conferidas pelo teste qa/tests/legal-consistency.
- Se o serviço passar a ser cobrado: refazer Termos e Política (cobrança, CDC, dados de pagamento, nova base legal, revisão por advogado).
-->
