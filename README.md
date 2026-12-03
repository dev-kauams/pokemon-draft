# Pokémon Draft

> Plataforma multiplayer privada de Pokémon Draft: os participantes disputam Pokémon em leilões com moedas fictícias, montam equipes com presets competitivos e se enfrentam em batalhas Singles 6v6 executadas pelo simulador do Pokémon Showdown.

**Documento principal de contexto e execução para Claude Code.** Leia este arquivo antes de implementar qualquer funcionalidade. Ele descreve o produto, as regras de negócio, a arquitetura desejada, os contratos entre módulos, as fases de desenvolvimento e os critérios de aceite.

> **Estado do projeto:** especificação inicial / MVP planejado. Este documento define o comportamento desejado, mas não comprova que funcionalidades já existam no repositório.

---

## 1. Instruções obrigatórias para Claude Code

Antes de escrever ou alterar código:

1. Inspecione a estrutura atual do repositório, `package.json`, dependências, scripts, configurações, banco de dados, rotas, componentes e documentação existente.
2. Identifique o que já está implementado e o que está ausente. Não presuma que o repositório está vazio.
3. Preserve as tecnologias, convenções e funcionalidades existentes quando forem compatíveis com esta especificação.
4. Apresente um plano curto com os arquivos/módulos que pretende alterar antes de uma implementação ampla.
5. Defina ou consulte os contratos compartilhados antes de desenvolver módulos que dependam uns dos outros.
6. Implemente em etapas pequenas, executáveis e testáveis. Não tente construir o produto inteiro em uma única alteração.
7. Execute os testes, lint, typecheck e build disponíveis após cada etapa relevante. Não declare uma tarefa concluída sem apresentar os resultados reais.
8. Atualize a documentação quando uma decisão técnica ou regra de negócio mudar.

### Regras de atuação

- Não substitua integrações reais por mocks ou dados estáticos para simular uma funcionalidade concluída.
- Não deixe regras críticas exclusivamente no frontend.
- Não invente métodos, APIs ou comportamentos do Pokémon Showdown. Consulte a documentação e os tipos da versão instalada.
- Não atualize dependências principais sem justificar a mudança e testar compatibilidade.
- Não altere contratos compartilhados silenciosamente. Informe os módulos impactados.
- Não faça refatorações amplas fora do escopo da tarefa.
- Não crie microserviços para este MVP. A arquitetura inicial é um monólito modular.
- Não copie o cliente visual do Pokémon Showdown. A aplicação terá interface própria e utilizará o simulador como motor de regras.
- Não use imagens, sprites, logotipos ou outros recursos visuais sem verificar as condições de uso e distribuição.
- Quando a implementação real divergir desta especificação, documente a divergência e sua justificativa; não mantenha documentação falsa.

### Protocolo de entrega de cada agente

Ao concluir uma tarefa, informe:

1. Funcionalidades implementadas.
2. Arquivos criados, alterados ou removidos.
3. Dependências adicionadas ou atualizadas.
4. Testes executados e resultados reais.
5. Limitações ou problemas ainda existentes.
6. Contratos, decisões ou dependências necessários para a próxima etapa.

---

## 2. Visão do produto

O Pokémon Draft é uma plataforma para grupos de amigos criarem salas privadas, disputarem Pokémon em um leilão compartilhado, montarem equipes de seis integrantes e participarem de um campeonato.

O leilão é o centro da experiência. O simulador do Pokémon Showdown é responsável pelas regras e cálculos das batalhas. O produto controla salas, participantes, orçamento fictício, lances, propriedade dos Pokémon, seleção de presets, confrontos, persistência e apresentação da experiência.

### 2.1. Decisões do MVP

| Área | Definição inicial |
|---|---|
| Público | Salas privadas entre amigos |
| Participantes | 2 a 8 por sala |
| Acesso | Código/link de convite |
| Formato de batalha | Singles 6v6 |
| Formato Showdown | `[Gen 9] National Dex AG` |
| ID do formato | `gen9nationaldexag` |
| Catálogo | National Dex compatível com a versão fixada do Showdown |
| Equipe por jogador | 6 Pokémon |
| Orçamento inicial | 100 moedas fictícias por participante |
| Lance mínimo | 1 moeda fictícia |
| Leilão | Um lote ativo por vez, compartilhado em tempo real |
| Montagem da equipe | Presets predefinidos, sem edição livre no MVP |
| Campeonato | Eliminação direta ou pontos corridos, configurável pelo anfitrião |
| Batalhas | Instâncias do simulador Pokémon Showdown no backend |
| Contas | Identidade/sessão de convidado suficiente para o MVP; sistema social completo fica fora do escopo |

Os valores são padrões iniciais. Quando fizer sentido, deverão ser configuráveis pelo anfitrião antes do início do leilão, respeitando limites definidos pelo servidor.

### 2.2. Sobre o formato National Dex AG

O formato escolhido é `[Gen 9] National Dex AG`, com ID esperado `gen9nationaldexag`. O alias `natdexag` aparece no repositório oficial do Showdown apontando para `[Gen 9] National Dex AG`.

O formato deve ser tratado como uma configuração versionada, não como uma string repetida em vários arquivos. A inicialização do backend deve verificar, na versão instalada do pacote, se o formato existe e corresponde ao esperado. Se o formato não estiver disponível, a aplicação deve falhar de forma explícita na inicialização/teste de integração; não deve trocar silenciosamente para outro formato.

**Importante:** “todos os Pokémon” significa que o catálogo deve abranger as espécies e formas reconhecidas pela Pokédex National Dex da versão utilizada. Isso não significa que toda combinação de espécie, habilidade, item e movimentos seja legal. O `TeamValidator` do formato é a autoridade final sobre a legalidade dos conjuntos.

O catálogo completo e a lista de Pokémon efetivamente elegíveis para o leilão são conceitos distintos:

- **Catálogo:** dados consultáveis de espécies, formas, tipos, atributos e identificadores.
- **Elegibilidade de leilão:** entrada do catálogo que possui pelo menos um preset válido para o formato fixado.
- **Meta de cobertura:** oferecer todos os Pokémon elegíveis pelo formato, com pelo menos um preset validado. Gaps devem ser contabilizados e reportados; nunca esconder espécies silenciosamente.

---

## 3. Jornada principal do jogador

1. Um anfitrião cria uma sala privada e define suas regras.
2. A aplicação gera um código/link de convite.
3. Os amigos entram, escolhem nomes de exibição e ficam no lobby.
4. Quando todos estiverem prontos, o anfitrião inicia o leilão.
5. O backend apresenta um Pokémon por vez. Todos os participantes podem dar lances válidos.
6. O servidor encerra cada lote, atribui o Pokémon ao vencedor, debita o valor e registra o histórico.
7. O leilão continua até cada participante possuir seis Pokémon.
8. Cada participante escolhe um preset disponível para cada Pokémon adquirido.
9. O servidor valida as seis equipes com o formato selecionado e congela um snapshot de cada equipe.
10. O anfitrião inicia o campeonato em eliminação direta ou pontos corridos.
11. O backend cria os confrontos e inicia batalhas pelo Pokémon Showdown.
12. O simulador determina os resultados. O backend persiste os resultados e atualiza o campeonato.
13. A aplicação apresenta a classificação, o histórico e o campeão.

---

## 4. Regras funcionais e de negócio

### 4.1. Salas privadas e lobby

**RF-01 — Criar sala**

O anfitrião pode definir:

- Nome da sala.
- Código/link de convite privado.
- Limite de participantes (mínimo 2, máximo 8 no MVP).
- Orçamento inicial por jogador (padrão: 100).
- Quantidade de Pokémon por equipe (fixa em 6 no MVP).
- Lance mínimo (padrão: 1).
- Duração de cada lote (padrão: 20 segundos).
- Extensão do cronômetro por lance no final (padrão: 5 segundos).
- Formato de batalha (fixo no MVP: Singles 6v6 / National Dex AG).
- Formato do campeonato (eliminação direta ou pontos corridos).

As configurações ficam bloqueadas quando o leilão começa.

**RF-02 — Entrar na sala**

- O convidado entra por código/link válido.
- O participante escolhe um nome de exibição sujeito a validação.
- O servidor cria uma identidade de participante e uma sessão segura.
- A sala mostra participantes, anfitrião e estado de prontidão.
- O anfitrião pode remover participantes enquanto a sala estiver no lobby.
- Após o início do leilão, a composição da sala fica bloqueada.

**RF-03 — Reconexão**

- A conexão de rede não é a identidade do jogador.
- Atualizar a página ou perder conexão não remove o participante nem perde seu saldo, Pokémon ou estado.
- Um token de sessão seguro permite recuperar a identidade de participante.
- Ao reconectar, o cliente recebe um snapshot autoritativo da sala e, quando aplicável, da batalha.
- A reconexão normal deve funcionar enquanto o processo responsável pela sessão/batalha continuar ativo.
- A recuperação após queda completa do processo de batalha é uma situação distinta e deve ser tratada pela política de interrupção descrita em “Resiliência”.

### 4.2. Catálogo Pokémon

**RF-04 — Catálogo consultável**

Cada registro de Pokémon/form deverá conter, quando disponível no Dex:

- `id` normalizado do Showdown.
- Nome de exibição.
- Nome/categoria da espécie-base.
- National Dex Number.
- Tipos.
- Atributos base.
- Habilidades disponíveis.
- Identificação de forma.
- Referências a sprites/recursos visuais autorizados.
- Disponibilidade e motivo de indisponibilidade no formato.
- Presets existentes e seus estados de validação.

O Dex do Pokémon Showdown é a fonte técnica para identificadores e dados necessários à simulação. O projeto não deve duplicar manualmente dados que possam ser consultados da versão fixada do Dex, salvo quando houver motivo de cache, indexação ou apresentação.

**RF-05 — Cobertura do catálogo**

- Importar ou indexar as espécies e formas reconhecidas pela versão fixada do National Dex.
- Não limitar o catálogo apenas a Pokémon que já possuam preset.
- Manter um relatório de cobertura: total catalogado, total elegível, total com preset válido e pendências.
- Um Pokémon só pode ser apresentado no leilão se tiver ao menos um preset validado para o formato.
- Não gerar um preset fictício ou declarar legalidade sem executar o validador.

### 4.3. Identidade de espécies e formas no draft

**RF-06 — Política de exclusividade**

A regra do draft deve evitar que um mesmo participante adquira versões redundantes da mesma espécie-base.

Política inicial:

- Formas temporárias de batalha, como Mega Evolução e outras transformações que acontecem durante o combate, não são lotes separados.
- Formas permanentes reconhecidas pelo Dex podem ser apresentadas como variantes selecionáveis, desde que tenham preset válido.
- A aquisição de uma forma reserva a espécie-base no elenco daquele participante. O participante não poderá adquirir outra forma da mesma espécie-base.
- A mesma espécie-base não poderá ser adquirida por dois participantes diferentes dentro da mesma sala, mesmo que a forma seja diferente.
- O identificador de espécie-base deve vir dos dados do Dex e ser normalizado no domínio; não usar comparações frágeis de texto/nome.
- O `TeamValidator` continua responsável pelas regras de Species Clause e legalidade do formato. A política de draft é uma regra adicional do produto.

Se a implementação revelar conflitos entre a política de exclusividade e as regras reais do formato, documentar a divergência e propor uma solução antes de alterar a regra.

### 4.4. Leilão

**RF-07 — Preparação**

- O backend cria uma fila de lotes a partir dos Pokémon elegíveis.
- A fila é única por sala e possui ordem persistida.
- Apenas um lote fica ativo por vez.
- O servidor é a autoridade sobre o lote, maior lance e cronômetro.
- O navegador apenas apresenta o tempo restante calculado a partir do prazo do servidor.

**RF-08 — Exibição do lote**

A interface apresenta:

- Pokémon/form atual e seus dados relevantes.
- Maior lance atual.
- Participante que detém o maior lance.
- Tempo restante.
- Saldo individual de cada participante (conforme visibilidade definida pela sala; padrão: público).
- Pokémon já adquiridos por cada participante.
- Quantidade de vagas restantes por equipe.
- Histórico recente de lances.

**RF-09 — Validação de lance**

Um lance só é aceito se:

1. O participante estiver autenticado na sala e conectado ou possuir uma sessão válida.
2. A sala estiver no estado de leilão ativo.
3. O lote estiver aberto.
4. O participante ainda tiver vagas na equipe.
5. O participante não for o atual maior ofertante.
6. O valor for inteiro e maior que o maior lance atual (ou igual/maior que o lance mínimo, quando ainda não houver oferta).
7. O participante tiver saldo suficiente.
8. O valor preservar o mínimo necessário para preencher todas as vagas restantes, caso vença o lote atual.

A validação acontece no servidor e deve ser repetida dentro da transação que confirma o lance.

**RF-10 — Limite máximo de lance**

Se `balance` for o saldo atual, `slotsNeeded` for a quantidade de vagas ainda não preenchidas antes de adquirir o lote atual, e `minBid` for o lance mínimo, então:

```text
maxBid = balance - ((slotsNeeded - 1) * minBid)
```

Exemplo: saldo 40, cinco vagas ainda necessárias e lance mínimo 1. O maior lance permitido para o lote atual é 36, preservando 4 moedas para as quatro vagas posteriores.

A regra deve ser calculada no backend a partir do estado atual. O frontend pode apresentar o limite para orientar, mas nunca decide se o lance é válido.

**RF-11 — Concorrência e desempate**

- O processamento dos lances de uma sala deve ocorrer em ordem serializável/ordenada.
- Lances concorrentes devem ser processados sequencialmente pelo servidor.
- O primeiro lance válido aceito pelo servidor atualiza o maior lance; um lance posterior precisa superar esse valor.
- Nunca confiar no horário enviado pelo navegador.
- Persistir `acceptedAt`, `sequence` e identificador idempotente da operação.
- O mesmo comando repetido não pode gerar dois lances.
- O participante que já detém o maior lance não pode aumentar o próprio lance no mesmo lote no MVP; deve aguardar ser superado para ofertar novamente.

**RF-12 — Cronômetro e extensão**

- O servidor persiste `endsAt` e estado do lote.
- O cronômetro da interface é apenas uma projeção de `endsAt`.
- Se um lance válido for aceito dentro da janela final configurada, o servidor adiciona a extensão definida (padrão: 5 segundos).
- A extensão e o novo prazo são persistidos e transmitidos a todos.
- Ao atingir o prazo, o servidor encerra o lote atomicamente.
- Um lance recebido após o encerramento é rejeitado, mesmo que o navegador ainda mostre tempo.

**RF-13 — Liquidação do lote**

Quando o prazo termina:

- Se houve lance válido, o maior ofertante vence.
- O valor final é debitado uma única vez.
- O Pokémon é vinculado ao vencedor.
- A espécie-base fica reservada na sala e no elenco do participante.
- Uma movimentação de carteira é registrada.
- O lote recebe estado `SOLD` e um vencedor.
- O próximo lote é iniciado após a persistência da liquidação.

Se não houve lance:

- O lote recebe estado `UNSOLD`.
- Ele pode voltar ao final da fila para uma tentativa posterior.
- O sistema precisa impedir loop infinito. Se a fila de lotes elegíveis for esgotada e ainda houver vagas, pausar o leilão e informar o anfitrião sobre a ausência de opções disponíveis, permitindo reapresentar um lote não vendido ou encerrar a sala de forma controlada.

**RF-14 — Encerramento do leilão**

O leilão termina automaticamente quando todos os participantes possuem exatamente seis Pokémon. Não iniciar a montagem de equipes se algum participante estiver incompleto.

**RF-15 — Histórico do leilão**

Registrar de forma persistente:

- Lote e Pokémon apresentados.
- Estado do lote.
- Participantes que ofertaram.
- Valor de cada lance.
- Ordem e horário aceito pelo servidor.
- Vencedor e preço final.
- Motivo de encerramento sem venda, quando aplicável.

### 4.5. Orçamento e carteira

**RF-16 — Moedas fictícias**

- Cada participante começa com o orçamento configurado (100 por padrão).
- As moedas existem apenas dentro da sala.
- Não têm valor monetário, não podem ser convertidas, compradas, transferidas entre jogadores ou sacadas.
- O saldo é calculado/atualizado por transações auditáveis.
- O saldo materializado deve ser reconciliável com o ledger de movimentações.
- O débito do lote deve ser atômico e idempotente.
- Não há apostas, prêmios em dinheiro ou economia global no MVP.

### 4.6. Team Builder e presets

**RF-17 — Presets**

Após o leilão, o participante configura cada Pokémon adquirido escolhendo um preset.

Um preset pode conter:

- Espécie/form.
- Item.
- Habilidade.
- Quatro movimentos ou quantidade permitida pelo formato.
- Natureza.
- EVs.
- IVs.
- Nível.
- Tera Type, quando aplicável ao formato.
- Metadados como nome, função, descrição curta, versão e origem.

Os nomes e identificadores devem seguir o formato esperado pelo Showdown. O modelo interno poderá ser tipado pelo projeto, mas o adaptador deverá converter para o tipo efetivo utilizado pela versão instalada.

**RF-18 — Preset mínimo e cobertura**

- Cada Pokémon elegível ao leilão deve ter ao menos um preset válido.
- Presets alternativos podem representar funções distintas, como atacante físico, atacante especial, defensivo ou suporte.
- Um conjunto válido não é necessariamente competitivo; não rotular como “melhor” ou “otimizado” sem critério e revisão.
- Presets gerados automaticamente precisam ser identificados como automáticos e passar pelo validador.
- Não selecionar movimentos aleatórios sem considerar compatibilidade de learnset e regras do formato.
- Manter versão e origem dos presets.
- Atualizar presets não altera equipes já congeladas.

**RF-19 — Seleção**

- O usuário só pode selecionar presets de Pokémon que adquiriu.
- Pode trocar o preset antes da confirmação da equipe.
- Não pode editar livremente movimentos, itens, habilidade, EVs ou IVs no MVP.
- A interface explica o conjunto selecionado sem permitir alterações fora das opções predefinidas.

**RF-20 — Validação da equipe**

Antes de confirmar:

- A equipe precisa conter exatamente seis Pokémon.
- Cada Pokémon precisa pertencer ao participante.
- Cada slot precisa possuir um preset existente e compatível.
- Não pode haver espécies-base duplicadas segundo a regra do draft.
- O TeamValidator do formato configurado deve aceitar a equipe completa.
- Erros do validador devem ser apresentados em linguagem compreensível, preservando detalhes técnicos no log.

O `TeamValidator` é separado do `BattleStream`; não presumir que iniciar uma batalha substitui a validação prévia da equipe.

**RF-21 — Confirmação e congelamento**

- Cada participante confirma sua equipe validada.
- O anfitrião só inicia o campeonato quando todos estiverem confirmados.
- Ao confirmar, salvar snapshot imutável de seis sets e metadados de versão.
- A equipe congelada registra o ID/versão do formato, versão do Showdown e versão dos presets.
- Não permitir alterações após o início do campeonato.

### 4.7. Campeonatos

**RF-22 — Configuração**

O anfitrião escolhe antes do início:

- Eliminação direta; ou
- Pontos corridos (todos contra todos).

A escolha fica bloqueada após a primeira partida começar.

**RF-23 — Eliminação direta**

- Gerar chave a partir dos participantes confirmados.
- Suportar quantidades que não sejam potência de dois usando `byes`.
- Cada confronto é composto por dois participantes.
- O vencedor avança; o perdedor é eliminado.
- A final determina o campeão.
- A geração da chave deve ser determinística e persistida.

**RF-24 — Pontos corridos**

- Cada participante enfrenta todos os outros uma vez no MVP.
- Vitória: 3 pontos.
- Empate: 1 ponto para cada participante.
- Derrota: 0 pontos.
- A tabela é atualizada após resultado final confirmado.
- Critérios de desempate, nesta ordem: pontos totais; confronto direto (quando aplicável); número de vitórias; partida de desempate entre participantes ainda empatados na disputa pelo título.
- Se o critério de confronto direto não resolver empate com mais de dois participantes, aplicar o próximo critério.

**RF-25 — Integridade dos confrontos**

- Cada partida pertence a um confronto persistido.
- Um confronto só pode receber um resultado final uma vez.
- Resultados repetidos devem ser rejeitados por idempotência e restrição de banco.
- Uma partida não pode avançar a chave nem somar pontos antes de ser finalizada pelo simulador.

### 4.8. Batalhas

**RF-26 — Inicialização**

1. Recuperar os snapshots congelados dos dois participantes.
2. Confirmar que os snapshots pertencem aos participantes do confronto.
3. Verificar novamente a versão/formato e validar as equipes.
4. Criar uma sessão de batalha no backend.
5. Instanciar o `BattleStream` com o formato configurado.
6. Registrar os jogadores `p1` e `p2` e suas equipes.
7. Enviar as solicitações e atualizações aos clientes corretos.

**RF-27 — Interface Singles**

A interface própria deve apresentar:

- Pokémon ativo de cada lado.
- Sprites/representações autorizadas.
- HP e status visíveis conforme as informações públicas/privadas do protocolo.
- Equipe e quantidade de Pokémon restantes.
- Menu de movimentos válidos.
- Menu de substituições válidas.
- Histórico de eventos da batalha.
- Turno/estado da partida.
- Timer de decisão se esse recurso for habilitado e definido no servidor.
- Recursos especiais permitidos pelo formato e solicitados pelo simulador.

**RF-28 — Decisões**

- O cliente envia apenas uma intenção de decisão (movimento/troca e parâmetros permitidos).
- O backend valida identidade, batalha, lado, estado e solicitação pendente.
- O backend encaminha a decisão ao `BattleStream` no formato esperado.
- Não aceitar comandos livres diretamente do navegador.
- Não assumir índices/slots válidos: as opções devem vir da solicitação atual do simulador.
- Decisões duplicadas ou antigas devem ser rejeitadas.

**RF-29 — Eventos de batalha**

O adaptador deve interpretar o protocolo do Showdown e converter mensagens relevantes em eventos de domínio/visualização, incluindo:

- Início da batalha e team preview.
- Entrada/troca de Pokémon.
- Uso de movimento.
- Dano e recuperação de HP.
- Status e alterações de atributos.
- Habilidades e itens ativados.
- Clima, terreno e efeitos de campo.
- Desmaio.
- Resultado final.

Não implementar manualmente regras de dano, tipos, habilidades, itens, efeitos, prioridade ou turnos. O simulador é a autoridade.

**RF-30 — Dados públicos e privados**

O protocolo possui mensagens com escopos diferentes. O backend deve separar rigorosamente:

- Atualizações públicas, visíveis aos dois participantes.
- Solicitações/dados privados de `p1`, visíveis apenas a `p1`.
- Solicitações/dados privados de `p2`, visíveis apenas a `p2`.
- Dados de espectadores futuros, que devem ser apenas públicos.

Nunca transmitir uma solicitação privada de decisão ao adversário ou a participantes que não sejam parte daquela sessão.

**RF-31 — Finalização**

- O simulador determina o vencedor ou empate.
- O backend detecta o encerramento pelo protocolo/estado do simulador.
- O resultado é persistido uma única vez.
- O log é armazenado conforme política de retenção.
- O confronto é marcado como concluído.
- A chave ou classificação é atualizada por serviço de domínio.
- O frontend não declara o resultado por conta própria.

---

## 5. Arquitetura técnica

### 5.1. Princípios

- Monólito modular no MVP.
- TypeScript em frontend, backend e pacotes compartilhados.
- PostgreSQL como fonte persistente de verdade.
- Backend autoritativo para todas as regras de jogo.
- Socket.IO para eventos em tempo real.
- Pokémon Showdown encapsulado por um adaptador.
- Domínio desacoplado de componentes React e do protocolo bruto do Showdown.
- Contratos compartilhados tipados e versionados.

### 5.2. Stack proposta

| Camada | Tecnologia | Uso |
|---|---|---|
| Frontend | React + TypeScript + Vite | Aplicação web |
| Estilos | CSS, CSS Nesting e BEM | Interface e componentes |
| Backend | Node.js + TypeScript | Regras do jogo |
| HTTP | Fastify | API e middlewares |
| Tempo real | Socket.IO | Lobby, leilão e batalhas |
| Banco | PostgreSQL | Persistência |
| ORM | Prisma | Modelagem, migrations e consultas |
| Validação de payload | Zod | Fronteiras HTTP/WebSocket |
| Simulador | `pokemon-showdown` | Regras e execução de batalhas |
| Testes unitários | Vitest | Domínio e serviços |
| Testes E2E | Playwright | Fluxos completos no navegador |
| Monorepo | pnpm workspaces (se não existir padrão equivalente) | Dependências e pacotes compartilhados |

A versão atual do repositório oficial do Pokémon Showdown consultada durante a elaboração declara Node.js `>=22.18.0`. Fixar uma versão Node compatível no projeto (`.nvmrc`, `.node-version` ou equivalente) e validar a versão exigida pela versão exata instalada; não assumir que a exigência nunca mudará.

### 5.3. Organização sugerida do repositório

Adaptar esta estrutura ao repositório real. Não recriar diretórios ou mover módulos existentes sem necessidade.

```text
pokemon-draft/
├── apps/
│   ├── web/
│   │   └── src/
│   │       ├── app/
│   │       ├── components/
│   │       ├── layouts/
│   │       ├── pages/
│   │       │   ├── Home/
│   │       │   ├── CreateRoom/
│   │       │   ├── JoinRoom/
│   │       │   ├── Lobby/
│   │       │   ├── Auction/
│   │       │   ├── TeamBuilder/
│   │       │   ├── Tournament/
│   │       │   └── Battle/
│   │       ├── hooks/
│   │       ├── services/
│   │       ├── stores/
│   │       ├── styles/
│   │       └── types/
│   └── api/
│       └── src/
│           ├── modules/
│           │   ├── auth/
│           │   ├── rooms/
│           │   ├── auction/
│           │   ├── pokemon/
│           │   ├── presets/
│           │   ├── teams/
│           │   ├── tournaments/
│           │   └── battles/
│           ├── infrastructure/
│           ├── realtime/
│           ├── common/
│           └── server.ts
├── packages/
│   ├── shared/              # DTOs, eventos e tipos compartilhados
│   ├── domain/              # Regras puras do domínio
│   └── showdown-adapter/    # Integração isolada com Pokémon Showdown
├── prisma/
│   ├── schema.prisma
│   └── migrations/
├── data/
│   ├── catalog/
│   └── presets/
├── docs/
│   ├── ARCHITECTURE.md
│   ├── GAME_RULES.md
│   ├── API_CONTRACTS.md
│   └── DEVELOPMENT_PLAN.md
├── docker-compose.yml
├── package.json
└── README.md
```

### 5.4. Responsabilidades dos módulos

**Frontend**

- Renderizar o estado recebido do servidor.
- Coletar ações do usuário.
- Mostrar feedback, loading, erro, reconexão e estado vazio.
- Manter apenas estado visual/local que não seja autoridade de domínio.
- Consumir API HTTP e eventos Socket.IO.

**Backend / domínio**

- Validar permissões e regras.
- Controlar estados da sala, leilão e campeonato.
- Aplicar transações de carteira e aquisições.
- Gerar e persistir confrontos.
- Orquestrar instâncias de batalha.

**Showdown Adapter**

- Encapsular o pacote e suas APIs.
- Validar equipes.
- Converter sets para o formato esperado.
- Criar e controlar `BattleStream`.
- Interpretar o protocolo.
- Filtrar dados públicos e privados.
- Expor eventos/solicitações normalizados ao domínio.

O restante do backend não deve importar classes internas do Showdown diretamente. O adaptador é a fronteira única.

---

## 6. Integração com Pokémon Showdown

### 6.1. Dependência e versão

- Instalar o pacote oficial `pokemon-showdown` no workspace do backend/adaptador.
- Fixar a versão exata e commitar o lockfile.
- Registrar a versão em metadata de partidas.
- Atualizações devem ser intencionais e acompanhadas de testes de formato, presets, protocolo e reprodução de partidas.
- Não modificar o código do simulador para implementar regra de produto.

### 6.2. APIs relevantes

| API | Responsabilidade |
|---|---|
| `BattleStream` | Executar uma batalha e receber mensagens do protocolo |
| `TeamValidator` | Validar uma equipe para um formato |
| `Teams` | Converter/empacotar/desempacotar equipes |
| `Dex` | Consultar espécies, formas, movimentos, itens e habilidades |
| Protocolo do simulador | Interpretar eventos e solicitações de decisão |

A documentação oficial mostra `BattleStream` como um stream de leitura/escrita: o backend escreve comandos de início/jogador/decisão e lê mensagens do simulador. O `TeamValidator` é uma API separada; a documentação de equipes mostra `validateTeam`, que retorna problemas quando a equipe é inválida e `null` quando é válida.

### 6.3. Fluxo mínimo de integração

```text
1. Carregar os dois TeamSnapshots congelados.
2. Conferir ownership e integridade dos snapshots.
3. Converter os sets para o modelo aceito pelo pacote instalado.
4. Validar cada equipe com TeamValidator no formato da partida.
5. Recusar início se qualquer equipe for inválida.
6. Criar BattleStream.
7. Enviar >start com formatid gen9nationaldexag.
8. Registrar p1 e p2 com nomes e equipes.
9. Consumir continuamente as mensagens de saída.
10. Separar mensagens públicas de solicitações privadas.
11. Enviar decisões validadas dos clientes ao stream.
12. Detectar fim, persistir log e resultado uma única vez.
```

### 6.4. Requisitos do adaptador

Criar uma interface interna equivalente a:

```ts
interface BattleAdapter {
  validateTeam(team: PokemonSet[], formatId: string): Promise<TeamValidationResult>;
  createBattle(input: CreateBattleInput): Promise<BattleHandle>;
  submitChoice(input: SubmitChoiceInput): Promise<void>;
  getSnapshot(battleId: string, viewerId: string): Promise<BattleViewSnapshot>;
  closeBattle(battleId: string): Promise<void>;
}
```

Este contrato é conceitual. O agente deve adaptá-lo ao código e aos tipos reais, documentando qualquer diferença.

**Não enviar mensagens privadas sem filtragem.** O protocolo do Showdown possui mensagens gerais e mensagens direcionadas a um lado/jogador. O adaptador deve classificar cada mensagem antes de publicar um evento no Socket.IO.

**Não entregar o protocolo cru sem necessidade.** O frontend deve receber eventos normalizados de domínio, não ficar fortemente acoplado às strings do protocolo. O log bruto pode ser armazenado para depuração/auditoria sob política definida.

---

## 7. Contratos de comunicação

Os nomes abaixo são a proposta inicial. O agente coordenador pode ajustar nomes para seguir convenções já existentes, mas deve manter a semântica documentada.

### 7.1. Eventos Cliente → Servidor

| Evento | Payload conceitual | Regra |
|---|---|---|
| `room:join` | `roomCode`, nome/sessão | Validar convite e identidade |
| `room:ready` | `ready` | Apenas participante da sala |
| `auction:bid` | `lotId`, `amount`, `operationId` | Backend valida integralmente |
| `auction:pass` | `lotId`, `operationId` | Registrar desistência do lote, se habilitada |
| `team:select-preset` | `pokemonId`, `presetId` | Preset precisa pertencer ao Pokémon adquirido |
| `team:confirm` | `teamVersion` | Validar e congelar equipe |
| `battle:choose` | `battleId`, decisão, `operationId` | Validar solicitação privada atual |

Todos os eventos devem ter confirmação/acknowledgement com resultado explícito (aceito/rejeitado e código de erro estruturado). Payloads precisam ser validados com Zod no servidor.

### 7.2. Eventos Servidor → Cliente

| Evento | Finalidade |
|---|---|
| `room:snapshot` | Estado consolidado da sala |
| `room:member-updated` | Entrada, saída, prontidão ou desconexão |
| `auction:lot-started` | Início do lote |
| `auction:bid-accepted` | Novo maior lance válido |
| `auction:timer-updated` | Novo `endsAt` após extensão |
| `auction:lot-ended` | Resultado do lote |
| `auction:state-updated` | Estado resumido do leilão |
| `team:updated` | Alteração de seleção de preset |
| `team:validation-result` | Erros ou sucesso de validação |
| `team:confirmed` | Equipe congelada |
| `tournament:updated` | Chave ou tabela atualizada |
| `battle:public-update` | Evento público da batalha |
| `battle:private-request` | Solicitação visível apenas ao jogador correspondente |
| `battle:choice-accepted` | Confirmação da decisão enviada |
| `battle:ended` | Resultado final |
| `system:error` | Erro estruturado e seguro para exibição |

### 7.3. REST/HTTP sugerido

| Método | Rota | Responsabilidade |
|---|---|---|
| `POST` | `/api/rooms` | Criar sala |
| `POST` | `/api/rooms/:code/join` | Entrar na sala |
| `GET` | `/api/rooms/:roomId` | Consultar snapshot permitido |
| `POST` | `/api/rooms/:roomId/start-auction` | Iniciar leilão (host) |
| `GET` | `/api/pokemon` | Pesquisar catálogo |
| `GET` | `/api/pokemon/:pokemonId` | Detalhes e presets |
| `GET` | `/api/rooms/:roomId/roster` | Consultar elenco próprio/visível |
| `POST` | `/api/rooms/:roomId/teams/confirm` | Validar e confirmar equipe |
| `POST` | `/api/rooms/:roomId/tournament/start` | Iniciar campeonato (host) |
| `GET` | `/api/rooms/:roomId/tournament` | Consultar chave/classificação |
| `GET` | `/api/battles/:battleId` | Consultar snapshot permitido da batalha |

Ações de tempo real (lances e decisões de batalha) devem utilizar Socket.IO com acknowledgement; não criar duplicidade de implementação REST e WebSocket sem uma necessidade clara.

---

## 8. Modelo de dados esperado

Os nomes abaixo são conceituais. O agente de backend deve mapear para o schema real e criar migrations consistentes.

| Entidade | Responsabilidade / campos relevantes |
|---|---|
| `GuestProfiles` ou `Users` | Identidade persistente, nome de exibição e metadados mínimos |
| `Sessions` | Token/sessão armazenado de forma segura, expiração e revogação |
| `Rooms` | Código, host, estado, regras e timestamps |
| `RoomMembers` | Participante, sala, papel, prontidão, presença e saldo materializado |
| `RoomEvents` | Histórico auditável de transições relevantes |
| `PokemonCatalog` | ID do Dex, espécie-base, forma, tipos e atributos indexados |
| `PokemonPresets` | Sets, formato, versão, origem e estado de validação |
| `AuctionLots` | Sala, Pokémon, posição na fila, estado, prazo, vencedor e preço |
| `AuctionBids` | Participante, lote, valor, sequência, `acceptedAt` e `operationId` |
| `WalletTransactions` | Créditos/débitos, motivo, referência e saldo resultante |
| `RosterEntries` | Aquisições por participante e espécie-base reservada |
| `TeamSnapshots` | Cópia imutável da equipe, formato e versões |
| `Tournaments` | Sala, formato, estado e configuração |
| `TournamentEntries` | Participantes e posição/semente na competição |
| `TournamentMatches` | Rodada, lados, estado, vencedor e resultado |
| `BattleSessions` | Confronto, instância, versão do Showdown, formato e estado |
| `BattleEvents` | Eventos normalizados e, quando necessário, referências ao log bruto |

### 8.1. Integridade no banco

- Índices e constraints devem impedir duplicidades de participante por sala.
- Uma aquisição por espécie-base deve ser única dentro da sala.
- Um lote só pode ter um vencedor.
- Um `operationId` não pode gerar dois lances/decisões confirmados.
- Uma movimentação financeira ligada a um lote deve ser única.
- Um confronto só pode ter um resultado final.
- Uma equipe congelada deve ser imutável no nível do domínio e protegida por versão/hash quando apropriado.
- As operações críticas devem utilizar transações e constraints do banco; validação apenas em memória não é suficiente.

### 8.2. Carteira e ledger

A carteira do participante pode manter um saldo materializado para leitura rápida, mas cada alteração deve gerar um registro em `WalletTransactions`.

A liquidação do lote deve executar atomicamente:

1. Confirmar lote ainda ativo e não liquidado.
2. Confirmar vencedor e maior lance persistido.
3. Confirmar saldo suficiente.
4. Debitar saldo.
5. Criar movimentação de carteira.
6. Criar `RosterEntry`.
7. Marcar espécie-base como reservada.
8. Marcar lote como vendido.

Se qualquer etapa falhar, toda a transação deve sofrer rollback.

---

## 9. Estados do domínio

Usar estados explícitos e transições validadas. Evitar múltiplos booleanos que permitam combinações impossíveis.

### 9.1. Estado da sala

```text
LOBBY
  └── AUCTION
        └── TEAM_BUILD
              └── TOURNAMENT
                    └── COMPLETED

Estados auxiliares, quando necessário: CANCELLED / PAUSED
```

### 9.2. Estado do lote

```text
QUEUED → ACTIVE → SOLD
                 └→ UNSOLD
```

`UNSOLD` pode voltar para `QUEUED` por regra controlada, sem apagar o histórico da tentativa anterior.

### 9.3. Estado da equipe

```text
INCOMPLETE → DRAFTING → VALIDATING → VALID
                                  └→ INVALID
VALID → CONFIRMED → FROZEN
```

### 9.4. Estado do confronto/batalha

```text
PENDING → READY → IN_PROGRESS → COMPLETED
                              └→ INTERRUPTED
                              └→ CANCELLED
```

Transições devem ser executadas por serviços de domínio e persistidas. Não aceitar transição arbitrária enviada pelo frontend.

---

## 10. Segurança, concorrência e resiliência

### 10.1. Autoridade do servidor

| Informação/operação | Autoridade |
|---|---|
| Saldo e transações | Backend + banco |
| Maior lance e prazo | Backend |
| Vencedor do lote | Backend |
| Propriedade de Pokémon | Backend + banco |
| Presets e equipe confirmada | Backend |
| Legalidade da equipe | TeamValidator do Showdown |
| Decisões aceitas na batalha | Backend + simulador |
| Vencedor da batalha | Simulador |
| Classificação/campeonato | Backend |

### 10.2. Controles obrigatórios

- Códigos de convite não sequenciais, com entropia adequada.
- Sessões seguras, com tokens não armazenados em texto puro no banco quando aplicável.
- Cookies `HttpOnly`, `Secure` em produção e política `SameSite` adequada, se forem utilizados cookies.
- Validação de origem/CORS e origem de WebSocket.
- Rate limiting para entrada em sala, lances e decisões.
- Autorização em cada evento e rota.
- Validação de payloads com Zod.
- Limites de tamanho de mensagens e nomes.
- Sanitização/escape de conteúdo apresentado como texto.
- Logs sem tokens, cookies ou segredos.
- Proteção de informações privadas do protocolo do Showdown.
- Idempotência nas ações que alteram estado.
- Transações para carteira, lances, aquisição e encerramento de confronto.

### 10.3. Concorrência no leilão

O leilão deve ter um único fluxo de decisão por sala. A implementação pode usar fila por sala, lock no banco ou outra solução compatível, mas deve garantir processamento ordenado e consistência entre processos.

Não confiar somente em um `Map` em memória se houver mais de uma instância de backend ou se a aplicação precisar sobreviver a reinícios. No MVP de instância única, o estado persistido no banco ainda deve ser suficiente para reconstruir o lote e seu prazo.

### 10.4. Reconexão e queda de processo

- Reconexão do navegador: recuperar snapshot e reautorizar o participante.
- Desconexão temporária: a partida continua no servidor; decisões pendentes seguem uma política de timeout definida.
- Reinício do backend: não presumir que uma instância `BattleStream` em memória pode ser restaurada automaticamente.
- Persistir comandos aceitos, versão do simulador, seed quando disponível, mensagens e estado da sessão para auditoria.
- Antes de prometer replay determinístico, provar com testes automatizados que a mesma versão, seed e sequência de comandos reproduzem o mesmo resultado.
- Se não houver recuperação confiável após queda do processo, marcar a partida como `INTERRUPTED`, preservar o log e aplicar uma política documentada de retomada/rematch/decisão do anfitrião. Nunca fabricar vencedor.

---

## 11. Interface e experiência

### 11.1. Telas do MVP

1. **Home:** apresentação do jogo e ações para criar/entrar em sala.
2. **Criar sala:** configurações do anfitrião.
3. **Entrar em sala:** código de convite e nome de exibição.
4. **Lobby:** participantes, prontidão, regras e início.
5. **Leilão:** Pokémon atual, timer, ofertas, saldo, elenco e histórico.
6. **Team Builder:** seis slots, seleção de preset e validação.
7. **Preparação do campeonato:** modo e confirmação dos participantes.
8. **Campeonato:** chave ou tabela de classificação, próximos confrontos e resultados.
9. **Batalha:** interface Singles com solicitações, movimentos, trocas e histórico.
10. **Resultado/histórico:** placar, log da batalha e situação do campeonato.

### 11.2. Diretrizes de UI

- Criar identidade visual própria, reconhecível como jogo de estratégia/competição.
- Priorizar legibilidade das informações de batalha, orçamento e leilão.
- Não reproduzir a interface do Pokémon Showdown como um iframe ou cópia integral.
- Usar componentes reutilizáveis e estados visuais coerentes.
- Todas as telas devem ter estados de carregamento, vazio, erro, reconexão e sucesso.
- Informações importantes do leilão devem continuar legíveis em telas menores.
- A interface de batalha deve separar claramente o campo, equipe, opções de decisão e log.
- Não depender exclusivamente de cor para comunicar estado; usar texto/ícones/labels acessíveis.
- Não usar sprites/imagens sem revisar origem, licença e autorização para distribuição.

### 11.3. Padrões de código frontend

- React + TypeScript.
- Componentes pequenos e com responsabilidade clara.
- CSS independente por componente, sem CSS Modules, salvo se o repositório existente já estabelecer outra convenção que precise ser preservada.
- BEM para nomes de classes.
- CSS Nesting para organizar estilos relacionados.
- Tokens CSS globais para cores, espaçamentos, tipografia, raios e sombras.
- Não misturar regras de domínio com renderização.
- Hooks/services separados para comunicação e lógica de interface.
- Não colocar estados críticos do jogo apenas em stores do cliente.

---

## 12. Agentes de desenvolvimento

A divisão abaixo representa responsabilidades. Agentes podem trabalhar em paralelo somente depois que contratos e interfaces estiverem definidos. Evitar que dois agentes alterem o mesmo arquivo/módulo simultaneamente.

### Agente 00 — Arquitetura e coordenação

**Objetivo:** coordenar o desenvolvimento e manter coerência entre os módulos.

Tarefas:

- Auditar o repositório e identificar implementações existentes.
- Validar stack e estrutura real.
- Definir contratos TypeScript e eventos compartilhados.
- Documentar estados/transições do domínio.
- Organizar dependências entre agentes.
- Revisar decisões técnicas e integrações.
- Garantir que o README e os documentos reflitam a implementação real.
- Integrar entregas sem reescrever módulos funcionais sem justificativa.

Entregáveis: documentação arquitetural, contratos, plano de execução e revisão das integrações.

### Agente 01 — Backend e banco de dados

**Objetivo:** construir a base persistente e as fronteiras da aplicação.

Tarefas:

- Configurar/ajustar Node.js, Fastify e Socket.IO.
- Configurar PostgreSQL e Prisma.
- Criar entidades, relacionamentos, índices e migrations.
- Implementar sessões/identidade de convidados.
- Implementar autorização e validação de payloads.
- Implementar serviços transacionais e ledger.
- Implementar persistência dos estados de sala e campeonato.
- Criar testes dos serviços e constraints críticas.

### Agente 02 — Pokédex e presets

**Objetivo:** fornecer catálogo e presets legalmente válidos.

Tarefas:

- Integrar com `Dex` do Pokémon Showdown fixado.
- Indexar espécies, formas, tipos, atributos e IDs.
- Identificar espécie-base e normalizar variantes.
- Definir catálogo completo versus elegibilidade de leilão.
- Construir pipeline de importação/atualização.
- Criar estrutura versionada de presets.
- Produzir presets básicos e alternativos quando disponíveis.
- Validar cada preset com `TeamValidator` no formato correto.
- Gerar relatório de cobertura e gaps.

Critério especial: nenhum Pokémon deve ser apresentado como leiloável sem ao menos um preset validado. Não ocultar falhas de cobertura.

### Agente 03 — Salas e leilões

**Objetivo:** implementar a mecânica central de draft.

Tarefas:

- Criar sala e código de convite.
- Implementar entrada, presença e reconexão.
- Implementar prontidão e bloqueio de configuração.
- Criar fila de lotes.
- Implementar lote ativo e timer autoritativo.
- Implementar lances, limite máximo e idempotência.
- Implementar extensão de tempo e desempate por ordem do servidor.
- Implementar liquidação transacional.
- Implementar exclusividade de espécie-base.
- Implementar fila de lotes não vendidos e encerramento seguro.
- Criar histórico e testes de concorrência.

### Agente 04 — Frontend e experiência

**Objetivo:** construir a aplicação visual e integrar os contratos reais.

Tarefas:

- Implementar navegação e layouts.
- Construir Home, Create/Join Room e Lobby.
- Construir interface do leilão e componentes de Pokémon.
- Construir Team Builder, campeonato e batalha.
- Integrar API e Socket.IO.
- Implementar estados de carregamento, erro, vazio e reconexão.
- Garantir responsividade e acessibilidade básica.
- Respeitar os padrões de TypeScript, BEM e CSS Nesting.

Não marcar integração como concluída enquanto estiver usando apenas dados simulados.

### Agente 05 — Team Builder e validação

**Objetivo:** transformar o elenco em equipes completas e congeladas.

Tarefas:

- Implementar os seis slots do elenco.
- Listar presets permitidos de cada Pokémon adquirido.
- Permitir seleção/troca de preset antes da confirmação.
- Apresentar detalhes dos sets.
- Integrar TeamValidator pelo backend/adaptador.
- Apresentar mensagens de validação.
- Impedir confirmação inválida.
- Criar snapshot imutável da equipe.
- Testar legalidade e integridade dos snapshots.

### Agente 06 — Simulador e batalhas

**Objetivo:** executar batalhas reais pelo Pokémon Showdown.

Tarefas:

- Instalar/fixar pacote e versão.
- Criar `showdown-adapter`.
- Validar equipes com `TeamValidator`.
- Criar instâncias `BattleStream`.
- Converter os sets para formato aceito.
- Implementar comandos e decisões.
- Interpretar protocolo.
- Separar mensagens públicas e privadas.
- Emitir solicitações privadas somente ao jogador correto.
- Persistir eventos, comandos aceitos e resultado.
- Implementar reconexão enquanto a instância estiver ativa.
- Testar partidas completas com equipes reais válidas.

### Agente 07 — Campeonatos

**Objetivo:** organizar confrontos, chave e classificação.

Tarefas:

- Implementar configuração do campeonato.
- Gerar chave de eliminação direta com byes.
- Gerar calendário round-robin.
- Implementar pontuação e desempates.
- Integrar resultados do serviço de batalhas.
- Garantir que resultados duplicados não avancem chaves nem somem pontos duas vezes.
- Identificar campeão e persistir encerramento.

### Agente 08 — QA, segurança e integração

**Objetivo:** validar o fluxo completo e procurar falhas de integridade.

Tarefas:

- Testar criação e entrada de salas.
- Testar vários clientes conectados.
- Testar lances concorrentes e saldo.
- Testar extensão/encerramento de cronômetro.
- Testar reconexão e repetição de eventos.
- Testar presets e validação de equipes.
- Testar partidas Singles reais.
- Testar vazamento de solicitações privadas.
- Testar eliminação direta e pontos corridos.
- Executar testes E2E de ponta a ponta.
- Produzir relatório de falhas e evidências.

---

## 13. Plano de implementação por fases

As fases são uma ordem de dependências, não uma exigência de terminar todo um módulo antes de qualquer outro começar. Desenvolver fatias verticais pequenas e integrar continuamente.

### Fase 0 — Auditoria e contratos

Responsável principal: Agente 00.

- Auditar o repositório.
- Documentar arquitetura real e lacunas.
- Definir schema inicial, estados e eventos.
- Definir versão/formato Showdown.
- Definir interfaces frontend/backend/adaptador.
- Criar plano técnico ajustado à estrutura real.

**Saída:** contratos aprovados e tarefas delimitadas.

### Fase 1 — Infraestrutura mínima

Responsáveis: Agentes 01 e 04.

- Backend e frontend executáveis.
- PostgreSQL/Prisma.
- Configuração de ambiente.
- Comunicação HTTP e Socket.IO.
- Sistema inicial de sessão/identidade.
- Design tokens e componentes-base.
- Pipeline de testes e lint.

**Saída:** aplicação sobe localmente e frontend conversa com backend real.

### Fase 2 — Catálogo e sala

Responsáveis: Agentes 02, 03 e 04.

- Indexação do Dex.
- Identificação de espécies e formas.
- Esquema de presets.
- Criar/entrar em sala.
- Lobby, participantes e prontidão.
- Snapshot e reconexão.

**Saída:** grupo de convidados consegue entrar na mesma sala e consultar catálogo.

### Fase 3 — Leilão funcional

Responsáveis: Agentes 01, 03 e 04.

- Fila de lotes.
- Lote ativo e timer autoritativo.
- Lances em tempo real.
- Limite de orçamento.
- Extensão de prazo.
- Liquidação e carteira.
- Exclusividade de aquisição.
- Encerramento com seis Pokémon por participante.

**Saída:** sala de teste consegue completar um leilão real com persistência.

### Fase 4 — Presets e Team Builder

Responsáveis: Agentes 02, 05 e 04.

- Presets iniciais.
- Cobertura e relatório de validação.
- Seleção de presets.
- TeamValidator.
- Confirmação e snapshots imutáveis.

**Saída:** todos os participantes possuem equipe completa e válida.

### Fase 5 — Batalha Showdown

Responsáveis: Agentes 06 e 04.

- BattleStream.
- Parser/protocolo.
- Fluxo de decisões.
- Filtro de dados públicos e privados.
- Interface Singles.
- Histórico e resultado.
- Reconexão.

**Saída:** dois participantes conseguem disputar uma partida completa dentro da aplicação.

### Fase 6 — Campeonatos

Responsável: Agente 07, com integração do Agente 06.

- Eliminação direta.
- Pontos corridos.
- Classificação e desempates.
- Atualização após resultados.
- Finalização e campeão.

**Saída:** ambos os formatos de campeonato funcionam com batalhas reais.

### Fase 7 — QA e estabilização

Responsáveis: Agentes 08 e 00.

- Testes de concorrência.
- Testes de reconexão.
- Testes de permissão e privacidade.
- Testes de integração e E2E.
- Revisão de logs e falhas.
- Revisão de documentação.
- Correções finais do MVP.

**Saída:** fluxo completo validado sem intervenção manual no banco.

---

## 14. Critérios de aceite do MVP

O MVP só deve ser considerado concluído depois que os cenários abaixo forem comprovados.

### Salas

- [ ] Anfitrião cria sala privada.
- [ ] Pelo menos dois e até oito participantes conseguem entrar.
- [ ] Código/link inválido é rejeitado.
- [ ] Identidade persiste após atualizar a página.
- [ ] Todos recebem estado consistente da sala.
- [ ] Apenas o anfitrião executa ações administrativas.
- [ ] Configurações ficam bloqueadas após início do leilão.

### Leilão

- [ ] Um lote é apresentado por vez.
- [ ] Todos os participantes recebem a mesma informação pública do lote.
- [ ] Lance inválido é rejeitado no servidor.
- [ ] Dois lances concorrentes são processados em ordem e apenas um maior lance válido prevalece.
- [ ] Limite de orçamento preserva moedas para vagas restantes.
- [ ] O cronômetro é autoritativo no backend.
- [ ] Lance no período final estende o prazo conforme configuração.
- [ ] Lance posterior ao encerramento é rejeitado.
- [ ] O lote é liquidado uma única vez.
- [ ] Saldo, ledger e aquisição ficam consistentes.
- [ ] Espécie-base não é duplicada na sala.
- [ ] Lotes sem lance são tratados sem loop infinito.
- [ ] Todos conseguem completar seis aquisições.

### Team Builder

- [ ] Cada Pokémon leiloável possui ao menos um preset validado.
- [ ] Usuário não seleciona preset de Pokémon que não adquiriu.
- [ ] A equipe contém exatamente seis Pokémon.
- [ ] Equipe inválida não pode ser confirmada.
- [ ] Equipe válida pode ser congelada.
- [ ] Alterar dados do preset depois não modifica snapshots existentes.

### Batalha

- [ ] Duas equipes válidas iniciam no formato configurado.
- [ ] A partida utiliza `gen9nationaldexag` na versão instalada e validada.
- [ ] Solicitações privadas chegam somente ao participante correto.
- [ ] Decisões inválidas, antigas ou duplicadas são rejeitadas.
- [ ] Movimentos e trocas funcionam.
- [ ] Eventos públicos são apresentados corretamente.
- [ ] O simulador determina o resultado.
- [ ] Resultado e histórico são persistidos uma única vez.
- [ ] Reconexão funciona enquanto a instância estiver ativa.

### Campeonato

- [ ] Eliminação direta gera chave correta.
- [ ] Byes são tratados corretamente.
- [ ] Pontos corridos gera todos os confrontos necessários.
- [ ] Pontuação e desempates são calculados corretamente.
- [ ] Uma partida concluída atualiza o campeonato uma única vez.
- [ ] Campeão é identificado e campeonato é finalizado.

### Teste vertical obrigatório

Executar uma sala com quatro participantes e completar o fluxo real:

```text
criar sala
→ convidar três participantes
→ iniciar leilão
→ adquirir seis Pokémon por participante
→ selecionar presets
→ validar e congelar equipes
→ iniciar campeonato
→ disputar partidas reais no Showdown
→ registrar resultados
→ concluir final e identificar campeão
```

O teste deve ocorrer sem alteração manual de dados no banco e sem mocks substituindo as integrações centrais.

---

## 15. Estratégia de testes

### Unitários

- Cálculo do lance máximo.
- Validação de lances.
- Reserva de espécie-base.
- Transições de estado.
- Liquidação de lote.
- Pontuação de campeonato.
- Critérios de desempate.
- Normalização de formas e IDs.

### Integração

- Prisma/PostgreSQL e constraints.
- Transações concorrentes de lances.
- Idempotência de eventos.
- Sessões e autorização.
- `TeamValidator` com equipes válidas e inválidas.
- `BattleStream` com duas equipes válidas.
- Parser e filtro de mensagens públicas/privadas.
- Persistência de resultado e atualização de confronto.

### E2E

- Criar sala e entrar com múltiplos navegadores.
- Completar leilão.
- Montar equipes.
- Iniciar campeonato.
- Disputar batalha.
- Finalizar campeonato.
- Recarregar navegador e recuperar sessão.

### Testes adversos

- Lance repetido com mesmo `operationId`.
- Lance simultâneo de dois participantes.
- Lance após fim do prazo.
- Dois processos tentando liquidar o mesmo lote.
- Repetir resultado de partida.
- Tentar acessar sala sem convite/permissão.
- Tentar enviar decisão de batalha para o lado errado.
- Verificar que o adversário não recebe solicitação privada.

---

## 16. Fora do escopo do MVP

Não implementar antes de o fluxo principal estar estável:

- Matchmaking público.
- Salas públicas descobríveis.
- Sistema social completo e lista de amigos.
- Chat global.
- Doubles, VGC e outros formatos.
- Edição livre de movesets, EVs, IVs, itens e habilidades.
- Troca de Pokémon entre participantes.
- Mercado entre jogadores.
- Moeda global, compra de moedas ou conversão monetária.
- Apostas ou prêmios em dinheiro.
- Ranking mundial e temporadas.
- Espectadores de batalhas.
- Bots adversários.
- Aplicativo mobile nativo.
- Sistema complexo de conquistas.

A arquitetura pode permitir evolução futura, mas esses recursos não devem atrasar o MVP.

---

## 17. Configuração e variáveis de ambiente

Criar `.env.example` com nomes claros e valores fictícios/placeholders. Nunca commitar segredos reais.

Variáveis esperadas (adaptar à implementação):

```dotenv
NODE_ENV=development
PORT=3000
WEB_ORIGIN=http://localhost:5173

DATABASE_URL=postgresql://postgres:postgres@localhost:5432/pokemon_draft

SESSION_SECRET=replace-with-a-long-random-secret
INVITE_CODE_SECRET=replace-with-a-long-random-secret

SHOWDOWN_FORMAT_ID=gen9nationaldexag
SHOWDOWN_PACKAGE_VERSION=pin-the-installed-version

LOG_LEVEL=info
```

Não assumir que todos os nomes acima já existem. Criar schemas de validação de ambiente e falhar na inicialização quando variáveis obrigatórias estiverem ausentes ou inválidas.

---

## 18. Recursos futuros

Somente após o MVP:

- Matchmaking público opcional.
- Mais formatos e gerações.
- Formatos doubles/VGC.
- Presets alternativos por temporada.
- Editor avançado de equipes.
- Espectadores com feed público.
- Replays e visualização de partidas anteriores.
- Estatísticas individuais.
- Histórico de salas e campeonatos.
- Ranking por modalidade.
- Sistema de perfis persistentes.
- Regras customizadas de sala.

Cada formato adicional deverá ter ID, versão, validação de presets, política de draft e testes específicos.

---

## 19. Licenças, marca e recursos visuais

- O Pokémon Showdown informa que seu servidor/simulador é distribuído sob licença MIT. Confirmar o arquivo de licença da versão efetivamente instalada.
- Não presumir que a licença do simulador também cobre o cliente oficial, sprites, imagens, nomes, marcas ou artes da franquia Pokémon.
- O projeto deverá criar interface própria e não incorporar o cliente oficial sem uma análise separada de licença.
- Antes de disponibilizar publicamente, verificar direitos e condições de uso de cada sprite, ilustração, logotipo, fonte e recurso externo.
- Não afirmar afiliação oficial com Nintendo, The Pokémon Company, Game Freak, Smogon ou Pokémon Showdown.
- Não distribuir assets sem origem e condições de uso documentadas.

---

## 20. Documentação técnica de referência

Consultar sempre a documentação correspondente à versão fixada do pacote; links para o repositório oficial:

- [Pokémon Showdown — repositório oficial](https://github.com/smogon/pokemon-showdown)
- [Battle Simulator (`SIMULATOR.md`)](https://github.com/smogon/pokemon-showdown/blob/master/sim/SIMULATOR.md)
- [Teams e TeamValidator (`TEAMS.md`)](https://github.com/smogon/pokemon-showdown/blob/master/sim/TEAMS.md)
- [Protocolo do simulador (`SIM-PROTOCOL.md`)](https://github.com/smogon/pokemon-showdown/blob/master/sim/SIM-PROTOCOL.md)
- [Formatos (`config/formats.ts`)](https://github.com/smogon/pokemon-showdown/blob/master/config/formats.ts)
- [Aliases de formatos (`data/aliases.ts`)](https://github.com/smogon/pokemon-showdown/blob/master/data/aliases.ts)
- [README do Pokémon Showdown e informações de licença](https://github.com/smogon/pokemon-showdown/blob/master/README.md)

### Verificações que o agente deve repetir no ambiente instalado

- Confirmar que `gen9nationaldexag` existe na versão fixada.
- Confirmar que o formato efetivamente resolve para `[Gen 9] National Dex AG`.
- Confirmar o comportamento do `TeamValidator` com a equipe completa.
- Confirmar o formato de entrada de equipes aceito pelo `BattleStream`.
- Confirmar e testar o protocolo de mensagens públicas e privadas.
- Confirmar a versão mínima de Node.js exigida pelo pacote instalado.

---

## 21. Prioridade imediata de execução

A primeira tarefa do Claude Code não é construir todas as telas. É auditar o repositório e produzir um plano de implementação compatível com o estado real do código.

Depois da auditoria, priorizar uma prova técnica pequena do simulador:

1. Instalar/fixar `pokemon-showdown` em um módulo isolado.
2. Confirmar o formato `gen9nationaldexag`.
3. Montar duas equipes de teste legais.
4. Validá-las com `TeamValidator`.
5. Executar uma partida Singles com `BattleStream`.
6. Ler solicitações de decisão e enviar movimentos/trocas.
7. Capturar o resultado e demonstrar a separação de dados públicos/privados.

Essa prova reduz o maior risco técnico do projeto antes do desenvolvimento completo do leilão e do frontend.

**Definição de pronto da primeira etapa:** documentação da auditoria, contratos iniciais e uma prova executável de batalha no backend, com testes reproduzíveis. Não declarar o MVP concluído nessa etapa.
