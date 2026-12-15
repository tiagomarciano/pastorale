# Plano de resposta a incidentes de segurança

**Sistema Pastoral da Saúde** · versão 1.0 · revisar anualmente

## O que é incidente

Qualquer acesso, perda, alteração, vazamento ou indisponibilidade **não autorizados** de dados pessoais. Exemplos:

- celular de um agente perdido ou roubado **com sessão aberta**;
- senha de Pároco ou administrador descoberta por terceiro;
- acesso estranho na Auditoria (alguém abrindo muitas fichas, fora do horário ou de outra paróquia);
- servidor invadido, backup exposto, banco apagado ou corrompido;
- planilha ou exportação de ficha enviada para a pessoa errada.

## Papéis

| Papel | Quem | O que faz |
|---|---|---|
| Coordenador do incidente | [NOME, operador do sistema] | conduz a resposta e registra tudo |
| Encarregado (DPO) da Diocese | [NOME] | decide sobre a comunicação à ANPD e aos titulares |
| Contato na Diocese | [NOME, chanceler/ecônomo] | autoriza medidas e fala em nome da Diocese |

## Passo a passo

### 1. Conter (imediato, na primeira hora)

- **Celular perdido:** o Pároco ou administrador abre **Usuários → [pessoa] → Redefinir senha** (encerra todas as sessões, inclusive a do celular perdido) e, se necessário, **Desativar**.
  Na próxima vez que esse celular tiver internet, o app apaga sozinho a cópia local dos dados. Enquanto ficar **sem internet**, a cópia continua lá (no máximo 30 dias): por isso, oriente todos os agentes a usar **bloqueio de tela** no celular.
- **Senha vazada:** redefinir a senha, redefinir as duas etapas e conferir na **Auditoria** o que foi aberto com aquela conta.
- **Servidor:** isolar o servidor, trocar chaves e senhas de acesso, preservar os registros (não apagar nada).

### 2. Avaliar (até 24 horas)

Registrar no **Formulário de incidente** (abaixo):

- quando aconteceu e quando foi descoberto;
- quais dados e de **quantas pessoas** (a Auditoria mostra quais fichas foram abertas ou exportadas);
- se há dados de saúde envolvidos (quase sempre: são **dados sensíveis**);
- o risco para as pessoas (constrangimento, discriminação, golpes por telefone, exposição do endereço de pessoa acamada ou sozinha).

### 3. Comunicar

- **Operador → Diocese:** em até **24 horas** (DPA, cláusula 2.7).
- **Diocese → ANPD:** quando o incidente puder causar **risco ou dano relevante**, pelo formulário no site da ANPD, em até **3 dias úteis** do conhecimento (Resolução CD/ANPD nº 15/2024). Confirme o prazo vigente no site da ANPD.
- **Diocese → titulares afetados:** no mesmo prazo, em linguagem simples, por telefone ou visita do agente/Pároco, dizendo o que aconteceu, quais dados, o que foi feito e o que a pessoa pode fazer (por exemplo, desconfiar de ligações pedindo dinheiro "em nome da paróquia").

### 4. Corrigir e aprender (até 30 dias)

- corrigir a causa (atualização, regra de acesso, treinamento);
- se preciso, restaurar do backup e conferir;
- reunião curta com o que aprendemos e atualização deste plano.

## Formulário de incidente

```
Nº: ____   Aberto por: __________________   Data/hora: ____/____/______ ____:____
Descoberto em: ____/____/______  Aconteceu em (estimado): ____/____/______
Descrição:
Contas/sistemas envolvidos:
Dados afetados (marque): [ ] identificação [ ] endereço/localização [ ] saúde [ ] visitas [ ] dados de agentes
Nº de pessoas afetadas: _____   Paróquias: __________________
Medidas de contenção (com horário):
Avaliação de risco: [ ] baixo [ ] relevante  Justificativa:
Comunicado à Diocese em: ____/____/______   À ANPD em: ____/____/______ (protocolo: ________)
Titulares comunicados em: ____/____/______  Como:
Causa e correção definitiva:
Encerrado em: ____/____/______   Assinaturas: ____________________  ____________________
```

Guarde os formulários por, no mínimo, 5 anos (inclusive os de incidentes que não precisaram ser comunicados).
