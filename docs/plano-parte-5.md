# Decisões + Contrato técnico — Parte 5 (lista por voz)

> Plano do líder (Maestro), 20/12/2026. O dono delegou as decisões ("faça tudo na sua sugestão… me pergunte
> apenas coisas muito importantes"; "não precisa me perguntar").
> A parte segue o que **já está publicado**:
> - Termos §8 ("Comandos de voz");
> - Política §2.6 ("Voz");
> - Avisos §4 (`aviso-microfone`).
> Os cabeçalhos já liberam só o microfone do próprio site (`Permissions-Policy: microphone=(self)`).

## O que os textos legais já prometem (obrigatório)
- **Voz opcional:** dá para digitar tudo.
- **Quem reconhece a fala:** o **navegador ou o celular** (Web Speech API), não nós. O Chrome/Android pode mandar o áudio ao Google; o Safari/iPhone, à Apple.
- **Áudio:** **não gravamos nem recebemos.** Só o **texto reconhecido** entra na lista.
- **Microfone:** só liga quando a pessoa toca no botão de falar.
- **Primeiro uso:** aparece o `aviso-microfone`, com "Usar a voz" e "Agora não".
- **Firefox:** a voz não funciona e o app manda usar a digitação.
- **Conferir e desfazer:** a pessoa confere o que o sistema entendeu e tem o botão **Desfazer**.

## Decisões do líder
- **D1, só front.**
  - Não há banco novo, Edge Function nem envio de áudio ou texto a terceiros nossos.
  - O texto reconhecido vira ops normais (`item.create`), que já passam pela fila, pela RPC e por todas as regras das Partes 2–4.
  - Não há nada para a CSP liberar: a Web Speech API é do navegador.
- **D2, onde fica o botão:**
  - um botão de microfone ao lado de "Adicionar item", na tela da lista do dono e na tela de quem recebeu o link (Parte 4);
  - toque para começar e toque para parar; ele também para sozinho depois de cerca de 8 s de silêncio ou 60 s no total;
  - estado visível ("Ouvindo…"), anunciado em `aria-live`;
  - em navegador sem suporte, o botão some e aparece uma dica curta: "Seu navegador não reconhece voz; digite o item".
- **D3, primeiro uso:**
  - o texto exato do `aviso-microfone`;
  - "Agora não" não liga o microfone;
  - a escolha fica guardada no aparelho, por conta ou sessão de comprador;
  - o pedido de permissão do navegador só aparece depois de "Usar a voz".
- **D4, entender a frase:** um parser local em português, com funções puras e testadas, transforma a fala em itens.
  - **Separadores:** vírgula, " e ", " mais ", "depois", "também" e pausa (resultado final da API).
  - **Quantidade:**
    - números por extenso de 1 a 20, mais dezenas e "meio/meia", "um e meio" e "dúzia/meia dúzia";
    - também dígitos com vírgula ou ponto.
  - **Unidade:**
    - quilo(s)/kg → kg; grama(s)/g → g; litro(s)/L → L; ml/mililitro(s) → ml;
    - pacote(s), caixa(s), dúzia(s), bandeja(s);
    - "unidade(s)" ou nada → un.
  - **Combinações:** quantidade decimal só com kg/g/L/ml (regra da Parte 2). Fora disso, arredonda para inteiro, com no mínimo 1.
  - **Exemplos:**
    - "dois quilos de arroz, um pacote de café e três leites" → Arroz 2 kg · Café 1 pacote · Leites 3 un;
    - "meio quilo de presunto" → Presunto 0,5 kg;
    - "uma dúzia de ovos" → Ovos 1 dúzia.
  - **Nome:**
    - tira artigos e preposições soltos no começo ("de", "do", "da", "um", "uma");
    - primeira letra maiúscula;
    - passa pelo `cleanName` e respeita os limites de tamanho;
    - pedaço vazio é ignorado.
  - **Sublista:** o item entra na sublista escolhida no "Adicionar item" (ou "Sem sublista").
  - **Duplicado:** se já existe na lista um item não marcado com a mesma chave (`itemKey`, Parte 3), soma a quantidade quando a unidade é igual (`item.update`); senão cria outro.
- **D5, conferir antes de entrar:**
  - Depois de falar, aparece um **resumo editável**, por exemplo "Entendi: Arroz 2 kg · Café 1 pacote · Leites 3 un", com botões "Adicionar" e "Cancelar".
  - Cada linha pode ser tirada ou ter nome, quantidade e unidade corrigidos.
  - Nada entra na lista sem "Adicionar".
- **D6, Desfazer:**
  - Depois de "Adicionar", um aviso "3 itens adicionados · **Desfazer**" fica 10 s na tela.
  - Desfazer manda `item.delete` dos criados (para a lixeira) e reverte as quantidades somadas.
  - Funciona sem internet, pela fila.
- **D7, privacidade:**
  - nada de áudio no app: sem `MediaRecorder` e sem `getUserMedia` próprio;
  - nada de transcrição em log, analytics ou `localStorage`, só o resumo na tela até confirmar;
  - `interimResults` aparece só na tela.
- **D8, idioma:** `lang = 'pt-BR'`. Sem dicionário de produtos: o nome é o que a pessoa falou.
- **D9, mock e testes:**
  - a Web Speech API é simulada nos testes (um objeto falso em `window.SpeechRecognition`/`webkitSpeechRecognition`);
  - o parser tem uma bateria de pelo menos 60 frases reais (variações de número, unidade, plural, "e"/"mais", ruído e frases vazias);
  - E2E: aviso → falar (simulado) → resumo → adicionar → aparece na lista → Desfazer.

## Ordem
1. **App** (Dev App): parser, botão, aviso, resumo, desfazer, nas duas telas.
2. **QA Segurança:**
   - confirmar a promessa legal: nenhum áudio, nada de transcrição guardada, o microfone só depois do aviso e do toque;
   - injeção pelo texto reconhecido (nomes com controles, bidi ou HTML);
   - limites (por exemplo, falar 300 itens);
   - A11y.
3. Correções e **v1.0.0 — as 6 partes concluídas**. Depois, o checklist de publicação com o dono (Supabase real, histórico do Git, revisão dos textos legais).
