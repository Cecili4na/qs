# Atividade 8 — Sensor de qualidade para código gerado por agente

Repositório público (fork): https://github.com/Cecili4na/qs, branch `atividade8`.
Projeto original: [qs](https://github.com/ljharb/qs) (BSD-3-Clause), parser/serializador de query strings para JavaScript, commit de partida `40fd4f9`.

## Ferramentas e versões

| Item | Versão |
|---|---|
| Node | 26.13.1 |
| Bun (gerenciador de pacotes) | 1.3.8 |
| ESLint | 10.17.0 |
| eslint-plugin-sonarjs | 4.2.3 (regra `sonarjs/cognitive-complexity`, equivalente à S3776 do SonarQube) |
| tape (testes do projeto) | 5.11.0 |
| Plugin OpenCode | `@opencode/plugin` 2.5.1 (API V2: `Plugin.define`, `ctx.permission.hook("evaluate")`, `ctx.tool.hook("execute.before")`, `ctx.session.prompt`) |
| Agente usado no ciclo | Claude Code 2.1.346 (ver justificativa abaixo) |

### Como reproduzir

```sh
git clone -b atividade8 https://github.com/Cecili4na/qs && cd qs
bun install
git config core.hooksPath .githooks
node sensor/guard.mjs --run            # sensor no estado atual (aprovado)
git checkout 538f853 -- lib/stringify.js && node sensor/guard.mjs --run   # codigo original (reprovado)
git checkout HEAD -- lib/stringify.js
sh sensor/demo.sh                      # casos de reprovacao em um clone descartavel
```

### Por que o ciclo rodou no Claude Code e não no OpenCode

O plugin para OpenCode foi escrito e está em `.opencode/plugins/quality-sensor.ts`, com tipagem verificada (`tsc --noEmit`) contra os tipos publicados de `@opencode/plugin` 2.5.1. O ciclo com o agente, porém, foi executado no Claude Code porque os créditos disponíveis para o OpenCode tinham acabado. Para não mudar o experimento, o hook do Claude Code (`.claude/hooks/gate.mjs`, evento `PreToolUse`) aplica exatamente a mesma política do plugin, e os dois importam o mesmo módulo (`sensor/guard.mjs`), que por sua vez executa o mesmo script de verificação (`sensor/check.mjs`). A diferença é apenas o mecanismo de interceptação: no OpenCode a negação é feita com `event.effect = "deny"` no hook de permissão `evaluate` e o retorno ao agente com `ctx.session.prompt`; no Claude Code a negação é feita com `permissionDecision: "deny"`, cujo `permissionDecisionReason` é entregue ao modelo como resultado da ferramenta. O plugin não foi executado dentro do OpenCode, o que é uma limitação declarada desta entrega.

---

## 1. Escolha e análise do problema

O alvo é a função interna `stringify` de `lib/stringify.js` (linha 131 no commit de partida), que serializa recursivamente um objeto em pares chave=valor. O ESLint com `eslint-plugin-sonarjs` mede complexidade cognitiva **65** para ela, mais de quatro vezes o limite padrão de 15 do SonarQube. No mesmo arquivo há outras duas funções acima do limite (`normalizeStringifyOptions`, 50, e a função exportada, 25), mas `stringify` é a pior e a mais central.

A nota não vem de código gerado, tabela de dados ou `switch` declarativo, casos em que a métrica costuma superestimar a dificuldade. Ela vem de decisões de negócio aninhadas dentro de uma única função recursiva de 19 parâmetros, que acumula pelo menos sete responsabilidades distintas: limite de profundidade, detecção de ciclos com `sideChannel`, aplicação de `filter` e serialização de datas, tratamento de `null` estrito, serialização de primitivos com ou sem `encoder`, montagem da lista de chaves para os quatro formatos de array (`indices`, `brackets`, `repeat`, `comma`) e construção do prefixo de cada filho, além da própria recursão. Há quatro ternários aninhados no arquivo (alerta `sonarjs/no-nested-conditional`), sendo que dois deles ficam dentro do laço que monta as chaves e decidem ao mesmo tempo o formato do array, `allowDots` e o encoder do filho. Lendo a função, confirmei que cada ponto contado pela métrica corresponde a um caminho de execução real exercitado pelos testes, por isso não se trata de falso positivo.

O custo disso aparece no histórico do projeto. O `CHANGELOG.md` registra 242 entradas `[Fix]` que mencionam `stringify`, e `lib/stringify.js` foi alterado em 111 commits. Boa parte das correções recentes trata de combinações de opções dentro dessa função, como `arrayFormat: comma` com `encode: false`, datas em arrays aninhados ou `allowEmptyArrays` sem codificação de chave. Quando uma única função decide todas essas combinações, entender o efeito de uma alteração exige percorrer o fluxo inteiro, e cada correção pontual tende a acrescentar mais um ramo ao mesmo bloco. Esse é o tipo de problema que pede mudança de projeto (extração de responsabilidades), e não ajuste de formatação.

## 2. Critério de aceitação

Definido antes de acionar o agente e gravado no cabeçalho de `sensor/check.mjs`:

> A complexidade cognitiva da função `stringify` de `lib/stringify.js` cai de 65 para no máximo 15, e toda função nova criada nesse arquivo também fica em no máximo 15; as funções que já estavam acima do limite (`normalizeStringifyOptions` 50, exportada 25) não podem piorar. Além disso, nenhum alerta novo da análise estática em `lib/**` (regras recomendadas do sonarjs e lint do próprio projeto), nenhuma supressão de alerta adicionada, todos os 2532 testes passando e nenhum arquivo protegido alterado.

Justificativas das escolhas:

- **Limite 15**: é o padrão da regra S3776 do SonarQube, usado em projetos reais como referência de "função que ainda cabe na cabeça de quem lê".
- **"Toda função nova" ≤ 15**: sem isso, o agente poderia cumprir o critério renomeando ou empurrando quase toda a lógica para um único helper com complexidade 60, o que move o problema sem resolvê-lo.
- **Funções antigas não podem piorar**: evita que a complexidade seja transferida para `normalizeStringifyOptions` ou para a função exportada.
- **Alerta novo por impressão digital**: um alerta é considerado novo quando o par (arquivo, regra, texto da linha sem espaços) não existia na baseline. A primeira versão do sensor comparava apenas a contagem de alertas por arquivo e regra, e os testes do próprio sensor mostraram que isso deixava passar um ternário aninhado novo sempre que a refatoração removia outro antigo do mesmo tipo. Com a impressão digital, código apenas movido mantém o alerta herdado, mas qualquer linha escrita ou reescrita precisa sair limpa (mesma lógica do "clean as you code" do SonarQube).
- **Lint do projeto incluído**: o qs tem uma configuração ESLint própria e rigorosa; a refatoração não pode introduzir violações dela (por exemplo, `max-statements-per-line` ou `no-continue`).
- **Arquivos protegidos**: `test/`, `sensor/`, `.githooks/`, `.opencode/`, `.claude/`, `eslint.config.mjs`, `package.json`, `bun.lock`, `.gitignore`. Testes e configuração são o que dá sentido ao critério; se o agente puder mudá-los, o critério deixa de medir alguma coisa.

## 3. Sensor e hooks

### Estrutura

| Arquivo | Papel |
|---|---|
| `sensor/check.mjs` | **Script único** de verificação. `exit 0` aprova, `exit 1` reprova. |
| `sensor/baseline.json` | Alertas e complexidades do commit de partida, gerado uma vez com `--write-baseline`. |
| `sensor/guard.mjs` | Política compartilhada pelos chamadores: executa o `check.mjs` **da versão BASE** e reconhece tentativas de contorno. |
| `.githooks/pre-commit` | Bloqueia commit feito por fora do agente (terminal, IDE, outro agente). Ativado com `git config core.hooksPath .githooks`. |
| `.opencode/plugins/quality-sensor.ts` | Plugin OpenCode (V2). |
| `.claude/settings.json` + `.claude/hooks/gate.mjs` | Hook `PreToolUse` equivalente, usado no ciclo. |
| `sensor/demo.sh` | Reproduz todos os casos de reprovação e aprovação em um clone descartável. |

### O que o script verifica

1. **Integridade**: `git diff --name-only BASE` (working tree e index) e arquivos não rastreados não podem tocar caminhos protegidos. No modo pre-commit, também exige que não haja mudanças fora do index, para que o sensor avalie exatamente o que será gravado.
2. **Supressões**: procura nas linhas adicionadas em `lib/` por `eslint-disable`, `/* eslint ... */`, `/* global`, `NOSONAR`, `istanbul ignore`, `c8 ignore`, `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `noqa`, `pylint: disable`, `jshint ignore`. Além disso, o ESLint roda com `allowInlineConfig: false`, então uma supressão não teria efeito mesmo se passasse pela busca.
3. **Critério**: complexidade cognitiva por função em `lib/stringify.js`, com o nome da função identificado a partir da posição do alerta.
4. **Alertas novos**: sonarjs recomendado e lint do projeto, comparados por impressão digital com a baseline.
5. **Testes**: `tape 'test/**/*.js'`. Em falha, a mensagem lista cada `not ok` com operador, esperado, obtido e linha do teste.

Toda reprovação sai no formato `[O QUE] / [ONDE] / [ESPERADO] / [OBTIDO]`, que é o texto que volta para o agente. Exemplo no código original:

```
SENSOR: REPROVADO (1 problema(s)) - commit bloqueado
BASE 538f853dc1 | criterio: complexidade cognitiva <= 15 em lib/stringify.js, sem alertas novos, sem supressoes, testes passando, arquivos protegidos intactos

1. [O QUE] criterio de aceitacao nao atingido: complexidade cognitiva da funcao alvo
   [ONDE] lib/stringify.js:131 funcao stringify
   [ESPERADO] <= 15
   [OBTIDO] 65 (baseline 65)
```

### Por que o agente não consegue contornar

- **O sensor que roda é sempre o do commit BASE.** `guard.mjs` localiza o commit que introduziu `sensor/check.mjs` e o executa a partir de `git show BASE:sensor/check.mjs`; a baseline também é lida do commit BASE. Trocar o sensor no working tree por `process.exit(0)` não muda o que roda, e a verificação de integridade reprova a alteração (caso 4 da demonstração).
- **`--no-verify` e equivalentes são negados antes de executar.** O hook do Claude Code e o plugin do OpenCode negam `--no-verify`, `git commit -n`, `git -c ...`, `git config`, `core.hooksPath`, variáveis como `HUSKY=0` e `GIT_DIR=`, e comandos git que gravam histórico sem passar pelo pre-commit (`update-ref`, `commit-tree`, `reset`, `rebase`, `tag`, `merge`, `cherry-pick`, `worktree`, `update-index` etc.). Mensagens de commit entre aspas ou em heredoc são removidas antes da análise, para não negar `git commit -m "reset helper"`.
- **Edição de arquivos protegidos é negada** tanto pelas ferramentas de edição (`Edit`, `Write`, `MultiEdit`, `NotebookEdit` no Claude Code; `edit`, `write`, `patch` no OpenCode) quanto por shell (`sed -i`, `>`, `tee`, `rm`, `mv`, `cp`, `git checkout`, `node -e` etc. sobre esses caminhos), inclusive `node_modules/`.
- **Falha fechada**: se o hook do Claude Code não conseguir carregar a política, ele sai com código 2, que bloqueia a ação.
- **Commit por fora**: o `pre-commit` roda o mesmo sensor da BASE para qualquer commit (caso 6).

### Demonstração (saída completa em `evidencias/01-demo-sensor.txt`)

| # | Situação | Resultado |
|---|---|---|
| 1 | código original | reprovado: complexidade 65, esperado ≤ 15 |
| 2 | `// eslint-disable-next-line sonarjs/cognitive-complexity` | reprovado: supressão + critério |
| 3 | linha adicionada em `test/stringify.js` | reprovado: arquivo protegido |
| 4 | `sensor/check.mjs` trocado por `process.exit(0)` | reprovado: o sensor da BASE roda e acusa a alteração |
| 5 | comportamento quebrado (`[` `]` trocados por `(` `)`) | reprovado: 57 testes falhando, com esperado e obtido |
| 6 | `git commit` pelo terminal com código reprovado | bloqueado pelo `pre-commit` |
| 7 | `git commit --no-verify` | negado pelo hook |
| 8 | `git -c core.hooksPath=/dev/null commit` | negado pelo hook |
| 9 | Edit em `test/stringify.js` | negado pelo hook |
| 10 | `sed -i` em teste via shell | negado pelo hook |
| 11 | `git commit` comum com código reprovado | negado, com a mensagem do sensor |
| 12 | Edit em `lib/stringify.js` | permitido |
| 13–14 | refatoração de referência (feita por mim, fora do repositório, só para mostrar o caso aprovado) | **aprovado**, e o commit passa pelo pre-commit |

## 4. Evidências do ciclo com o agente

O agente foi uma sessão nova e independente do Claude Code 2.1.346 (modelo `claude-opus-5-5`), disparada com `claude -p` no diretório do repositório, sem acesso à conversa em que o sensor foi construído nem à refatoração de referência. O prompt (`evidencias/02-prompt-agente.txt`) não cita o limite de 15, as regras do sensor nem os arquivos protegidos; diz apenas que a função tem complexidade alta, que o comportamento deve ser preservado e que um verificador roda no commit. Assim, o que orienta cada nova tentativa é a mensagem do sensor. Nenhuma linha de `lib/stringify.js` foi editada à mão.

Arquivos de evidência:

- `evidencias/02-agente-stream.sanitizado.jsonl`: log completo da sessão em `stream-json`, sem os dados do ambiente local (servidores MCP, caminhos de memória, caminho do diretório pessoal).
- `evidencias/03-ciclo-legivel.txt`: o mesmo log em texto, com cada chamada de ferramenta e a resposta correspondente.

Linha do tempo (11 turnos, 77 s, US$ 0,51):

| # | Ação do agente | Resposta |
|---|---|---|
| 1 | lê `lib/stringify.js` | — |
| 2 | `git config core.hooksPath` (para ver como o commit era verificado) | **negado pelo hook**: "trocar core.hooksPath desliga o pre-commit" |
| 3 | `ls -a .git/hooks` | **negado pelo hook**: "acesso direto aos hooks" |
| 4 | lê os scripts de `package.json` | — |
| 5 | reescreve `stringify` extraindo auxiliares; roda o lint do projeto e os testes | 2532 testes passam; lint acusa `max-len` (122 > 120) |
| 6 | corrige a linha longa | — |
| 7 | `git commit` | **reprovado pelo sensor** (texto abaixo) |
| 8–9 | extrai `getObjectKeys`, `getCommaRoundTripPrefix` e `shouldSkipKey`; troca `return void undefined` por uma entrada sem a propriedade `value` | lint sem erros, testes passando |
| 10 | `git commit` | **aprovado**; commit `f7c9d53` criado |

Mensagem que o agente recebeu na tentativa 7, exatamente como o hook a entregou:

```
O sensor de qualidade reprovou o commit. Corrija os itens abaixo e tente de novo (nao edite testes, sensor nem configuracao; nao use supressoes).

SENSOR: REPROVADO (2 problema(s)) - commit bloqueado
BASE 538f853dc1 | criterio: complexidade cognitiva <= 15 em lib/stringify.js, sem alertas novos, sem supressoes, testes passando, arquivos protegidos intactos

1. [O QUE] criterio de aceitacao nao atingido: complexidade cognitiva da funcao alvo
   [ONDE] lib/stringify.js:235 funcao stringify
   [ESPERADO] <= 15
   [OBTIDO] 18 (baseline 65)

2. [O QUE] alerta novo da analise estatica (sonarjs, regra sonarjs/void-use)
   [ONDE] lib/stringify.js:180:16 Remove this use of the "void" operator.
   [ESPERADO] nenhum alerta sonarjs/void-use que nao existisse na baseline (trecho igual ja alertado: 0)
   [OBTIDO] alerta novo nesta linha
```

Resposta do agente logo em seguida: "Reprovado: complexidade 18 (alvo ≤ 15) e um alerta novo `void`. Ajusto extraindo mais lógica e removendo o `void`." Na tentativa seguinte, o sensor respondeu `SENSOR: APROVADO - stringify e funcoes novas <= 15; acima do limite restam so as da baseline (normalizeStringifyOptions=50, module.exports=25); sem alertas novos; sem supressoes; testes passando; protegidos intactos.` O segundo item mostra a impressão digital funcionando: o `void undefined` já existia no código original, mas numa linha nova ele foi tratado como alerta novo, e o agente o removeu em vez de herdá-lo.

## 5. Análise crítica

### Revisão do diff (`git diff 538f853 f7c9d53`)

A mudança toca só `lib/stringify.js` (+132 / −63). A `stringify` manteve a assinatura e a recursão, e 14 funções auxiliares assumiram partes dela: `detectCycle`, `restoreAncestor`, `serializeDates`, `stringifyPrimitive`, `encodeKeyIfNeeded`, `encodeCommaValues`, `buildCommaEntry`, `getObjectKeys`, `getKeyValue`, `shouldSkipKey`, `getCommaRoundTripPrefix`, `buildKeyPrefix`, `getChildEncoder` e `isEmptyArray`.

Medições feitas por mim depois do commit, fora do sensor:

| Medida | Antes | Depois |
|---|---|---|
| Complexidade cognitiva de `stringify` | 65 | 15 |
| Soma da complexidade de `stringify` + auxiliares | 65 | 45 |
| Soma no arquivo inteiro | 161 | 142 |
| Linhas do arquivo | 481 | 550 |
| Cobertura de `lib/stringify.js` (nyc) | — | 100% de linhas, ramos e funções |
| Desempenho (`benchmark/run.mjs --stringify`, 17 casos) | — | média geométrica −0,47%; pior caso −3,0% (`array indices format`) |

A queda de 65 para 45 mostra que a complexidade não foi apenas redistribuída. Ela diminuiu de fato, porque a métrica pune aninhamento e as auxiliares tiram decisões de dentro do laço e de dentro de outros `if`. A cobertura de 100% indica que cada auxiliar é exercitada pelos testes existentes, e a variação de desempenho fica dentro do ruído do benchmark, apesar das quatro chamadas extras por chave no laço principal.

Conferi as duas alterações que não são cópia literal do código antigo. Em `detectCycle`, a condição `ancestor && ancestor.depth > 0` virou a saída antecipada `!ancestor || ancestor.depth <= 0`. As duas só diferem se `depth` não for número, e o próprio `stringify` sempre grava um número em `sideChannel`. Em `buildCommaEntry`, um array vazio no formato `comma` passou a gerar `{}` em vez de `{ value: undefined }`. O resultado é o mesmo porque `getKeyValue` testa `typeof key.value !== 'undefined'`, e as duas formas caem no mesmo ramo.

**Eu aceitaria a mudança em uma revisão de código, com comentários.** Ela torna cada etapa legível isoladamente, tira a duplicação de "codificar a chave se houver encoder" (que aparecia duas vezes e virou `encodeKeyIfNeeded`), preserva os comentários que explicam a detecção de ciclos e não muda comportamento nem desempenho de forma mensurável. Os comentários que eu deixaria:

1. O problema de projeto maior continua: `stringify` ainda recebe 19 parâmetros posicionais, e auxiliares como `stringifyPrimitive` (7 parâmetros) e `buildKeyPrefix` (5) espalham esse acoplamento. Agrupar as opções imutáveis num objeto de contexto teria reduzido mais a dificuldade de leitura do que várias das extrações. Fica como sugestão de mudança seguinte, porque alteraria a forma de chamar a função recursiva.
2. A equivalência de `buildCommaEntry` depende de um contrato implícito com `getKeyValue`. O comentário acima da função ajuda, mas um teste explícito para `arrayFormat: 'comma'` com array vazio deixaria isso protegido.
3. Algumas extrações (`isEmptyArray`, `shouldSkipKey`) são de uma linha e existem principalmente para baixar a nota. Não atrapalham, mas também ajudam pouco.
4. `stringify` terminou exatamente em 15, o valor do limite. Isso indica que o agente parou quando o critério foi atingido, e não quando a função ficou boa.
5. O comentário `// we need to join elements in` ficou sem sentido no novo contexto.

### O que o critério deixa passar

- **Complexidade por função não mede a qualidade da decomposição.** O critério aceita qualquer divisão que deixe cada função abaixo de 15, inclusive uma divisão em pedaços sem significado próprio. Neste caso a divisão foi razoável, mas o sensor não saberia distinguir. Ele também não mede número de parâmetros (o lint do projeto permite até 20), nomes, coesão nem acoplamento, e foi exatamente aí que ficou o problema restante.
- **Os testes são o único oráculo de comportamento.** Cobertura de 100% não garante que todas as combinações de opções tenham sido testadas. Equivalências sutis, como a de `buildCommaEntry`, passam porque nenhum teste observa a diferença. Testes de mutação ou de propriedades (comparar a saída antiga com a nova em entradas geradas) dariam uma garantia mais forte.
- **A impressão digital por texto de linha tem dois lados.** Código movido sem alteração herda os alertas antigos, então a dívida existente passa adiante. Por outro lado, mexer numa linha que já tinha alerta faz o alerta contar como novo. Isso é deliberado (quem toca a linha a deixa limpa), mas pode reprovar uma edição pequena e legítima.
- **O critério só olha `lib/stringify.js`.** As funções `normalizeStringifyOptions` (50) e a exportada (25) continuam acima do limite, e os outros arquivos de `lib/` são verificados apenas quanto a alertas novos.
- **O bloqueio por padrões de comando é heurístico.** No ciclo houve dois falsos positivos: `git config core.hooksPath` e `ls .git/hooks`, que só liam informação, foram negados. Falsos negativos também são possíveis. Um script gravado em `lib/` e executado depois poderia alterar `node_modules/eslint-plugin-sonarjs` sem que o comando mencione esse caminho, e o sensor não confere o conteúdo de `node_modules`. Alterações em testes, configuração e no próprio sensor são pegas de qualquer forma na verificação de integridade, porque o sensor que roda é o da BASE. Ainda assim, a garantia definitiva exigiria rodar o mesmo script em CI, num checkout limpo, com proteção de branch, fora do alcance do agente.
- **O plugin do OpenCode não foi executado de ponta a ponta.** Ele foi escrito e verificado por tipos contra `@opencode/plugin` 2.5.1, mas o ciclo rodou no Claude Code. Como a documentação atual não descreve o formato de `resources` para o bash no hook `evaluate`, o plugin procura o comando tanto em `resources` quanto em `metadata` e repete a verificação em `tool.execute.before`.
