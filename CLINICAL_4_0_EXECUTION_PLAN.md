# Programa clínico 4.0 — controle de execução

Baseline de código: b8f99987fedbe6e19ddc80afd04939f52990b756 (referência consultada em 30/11/2026).
Este arquivo não contém dados clínicos. Nenhuma marca de aceite pode ser inferida de CI, documentação ou de inspeção estática.

## Gate P0 — bloqueador de publicação

- [ ] Inventário local e remoto de stores, contagens e vínculos, sem dados pessoais em logs.
- [ ] Backup real cifrado, hash, restore isolado e teste de recuperação seletiva.
- [ ] Auditoria dos registros no cofre desbloqueado e das fontes clínicas autorizadas.
- [ ] Sincronização bidirecional com dois dispositivos reais.
- [ ] Regressão E2E com base exclusivamente sintética.
- [ ] Aceite do profissional responsável.

## Backlog (48 hotfixes)
Status inicial: ABERTO. EM REVISÃO não significa homologado.

| ID | Entrega | Estado |
| --- | --- | --- |
| HF-001 | Inventário e baseline | Parcial: baseline de código |
| HF-002 | Backup cifrado e restore isolado | Bloqueado: cofre real |
| HF-003 | Auditoria de registros e fontes | Bloqueado: cofre real |
| HF-004 | Operações de escrita centralizadas | Aberto |
| HF-005 | Bloqueio de escrita automática não autorizada | Em revisão: importador privado somente leitura |
| HF-006 | Identidade inequívoca paciente/sessão | Em revisão: evento, sessão e conferência; aprovação vinculada à revisão da fonte |
| HF-007 | Sincronização bidirecional | Bloqueado: dois dispositivos |
| HF-008 | Segurança, privacidade, permissões | Aberto |
| HF-009 | Classificação das fontes | Parcial: triagem conservadora de fonte institucional e resumo indisponível |
| HF-010 | Conciliação Meet/Drive/Gmail | Em revisão: consulta Calendar/Meet, transcrições paginadas e recuperação Gmail/Drive |
| HF-011 | Recuperação seletiva | Bloqueado: cofre e versões originais |
| HF-012 | Rascunhos de registros faltantes | Bloqueado: auditoria local |
| HF-013 | Histórico e versionamento | Aberto |
| HF-014 | Comparador de evidências e versões | Aberto |
| HF-015 | Bloqueio de finalização automática | Em revisão: importador privado somente leitura |
| HF-016 | Central de revisão | Parcial: procedência, visualização de evidências e fila de fontes recuperadas |
| HF-017 | Cockpit Hoje | Em revisão: cockpit Hoje integrado |
| HF-018 | Paciente 360 | Em revisão: Paciente 360 integrado |
| HF-019 | Navegação e ações | Aberto |
| HF-020 | Pesquisa contextual local | Aberto |
| HF-021 | Sistema visual | Aberto |
| HF-022 | Responsividade | Aberto |
| HF-023 | Briefing pré-sessão | Em revisão: briefing exclui rascunhos e plano não validado |
| HF-024 | Interface durante sessão | Aberto |
| HF-025 | Notas rápidas seguras | Aberto |
| HF-026 | Registro de intervenções | Aberto |
| HF-027 | Encerramento e revisão | Aberto |
| HF-028 | Vínculo evolução/tarefa/continuidade | Aberto |
| HF-029 | Conceitualização cognitiva e esquemas | Aberto |
| HF-030 | Plano validado e versionado | Aberto |
| HF-031 | Objetivos operacionais | Aberto |
| HF-032 | Linha de base e medidas | Aberto |
| HF-033 | Monitoramento de intervenções | Aberto |
| HF-034 | Sinais de reavaliação | Aberto |
| HF-035 | Consulta autorizada ao histórico | Aberto |
| HF-036 | Síntese fundamentada | Aberto |
| HF-037 | Padrões e hipóteses | Aberto |
| HF-038 | Sugestões contextualizadas | Aberto |
| HF-039 | Procedência e revisão | Aberto |
| HF-040 | Livro-razão | Parcial: conferência financeira por vínculo explícito |
| HF-041 | Créditos e pacotes | Aberto |
| HF-042 | Elegibilidade de cobrança | Parcial: fila de revisão; nenhuma cobrança automática |
| HF-043 | Projeções e renovação | Aberto |
| HF-044 | Cobranças e recibos assistidos | Aberto |
| HF-045 | Consolidação de módulos | Aberto |
| HF-046 | Desempenho e acessibilidade | Aberto |
| HF-047 | Observabilidade e recuperação | Aberto |
| HF-048 | E2E global e homologação | Aberto |

## Escopo do candidato inicial
O importador privado antigo deixa de executar gravações automáticas e passa a produzir apenas contagens de conferência mediante comando explícito. A política pura exige identidade estável, sessão única e realizada independentemente, data/hora exata e ID da fonte; preserva registros existentes. Um candidato não comprova conteúdo da fonte nem autoriza escrita. Fluxos antigos de importação ficam temporariamente indisponíveis nesta branch. A aplicação governada, interface de aprovação e histórico de versões serão etapas separadas. Nenhum dado clínico é incluído no código ou nos testes.

Teste sintético: `node tests/clinical-private-import-policy-v400.test.mjs`.
A lógica das 18 verificações foi executada na preparação da branch; a execução do arquivo Node, CI e E2E reais permanecem pendentes.

## Regras de publicação
Branch de trabalho e PR draft; não fazer merge enquanto Gate P0 estiver aberto. Não substituir cofre real por fixtures nem testar restore destrutivo. Rollback de código não reverte dados, que exigem recuperação seletiva validada. Não enviar conteúdo clínico a serviços externos sem governança e autorização apropriadas.

## Segunda etapa do candidato — UI e segurança

- Cockpit Hoje: próximo atendimento, pendências acionáveis, sessões sem evolução e vínculos ambíguos.
- Paciente 360: evolução finalizada vinculada, objetivos, plano validado, tarefas e próximo atendimento. A validação registrada não equivale a auditoria do conteúdo original.
- Histórico: metadados de procedência e conferência, sem afirmar comprovação de autoria.
- Briefing: utiliza somente evolução finalizada com vínculo inequívoco; não extrai ações de plano assistido não validado.
- Gemini: rejeita associação ambígua e não marca cobertura somente pela data.
- Financeiro: painel de conferência por vínculos explícitos; não efetua alocação, cobrança ou alteração do livro-razão.

Verificação: 46 asserções sintéticas (18 importação, 18 visão clínica, 10 financeiro) executadas sobre o conteúdo relido da branch, com executor JavaScript isolado e asserções equivalentes. Verificação de sintaxe de oito módulos alterados (imports removidos para análise sintática); não equivale a execução Node integral, integração DOM, CI, Lighthouse ou E2E autenticado. Gate P0 permanece aberto; não houve publicação nem acesso ao cofre ativo.

## Terceira etapa — integração ampliada de fontes

- Autorização opcional explícita para Meet e Gmail; os escopos de leitura não são requisito da operação básica. O Gmail concede escopo amplo, embora a consulta do aplicativo seja delimitada por remetente e janela da sessão.
- Consulta selecionada pelo profissional: evento Calendar por ID, código Meet, intervalo real e conferência única; recuperação paginada de participantes e entradas de transcrição, sem persistir o texto integral.
- Gmail: busca por notificações Gemini, validação de links Docs, leitura no Drive e apresentação de candidatos da data; encaminhamento explícito à fila, sem vincular automaticamente.
- Conciliação: documentos renomeados e data no cabeçalho; classificação conservadora e bloqueio de síntese insuficiente; vínculo explícito com sessão realizada ou código compatível, sem aprendizado automático de aliases. Confirmação manual vinculada à revisão do documento.
- Transcrição é fonte de conferência; ainda não há síntese clínica automática baseada no conteúdo integral nem comprovação de presença individual. O rascunho permanece derivado de resumo/detalhes e exige revisão. Não há reescrita de prontuários finalizados.
- Referências: https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords/list ; https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.transcripts.entries/list ; https://developers.google.com/workspace/gmail/api/guides/list-messages.
- 18 novos cenários sintéticos aprovados em executor JavaScript isolado, sem prova de integração com APIs reais. A disponibilidade de APIs, escopos, retenção dos artefatos, OAuth, UI autenticada e fluxo completo permanecem dependentes de homologação. Gate P0 permanece aberto.
