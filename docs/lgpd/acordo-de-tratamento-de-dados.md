# Acordo de tratamento de dados pessoais (DPA)

**Anexo ao contrato de assinatura do sistema Pastoral da Saúde**

**CONTROLADORA:** [NOME DA DIOCESE], CNPJ [CNPJ], [ENDEREÇO], representada por [NOME, CARGO].
**OPERADORA:** [NOME DO FORNECEDOR], CNPJ [CNPJ], [ENDEREÇO], representada por [NOME, CARGO].

## Cláusula 1 — Objeto

1.1. Este acordo regula o tratamento de dados pessoais feito pela OPERADORA em nome da CONTROLADORA, para prestar o serviço de sistema de acompanhamento da Pastoral da Saúde (o "Serviço"), conforme a Lei nº 13.709/2018 (LGPD).

1.2. **Dados tratados:** dos assistidos (identificação, contato, endereço, localização, dados de saúde, registro de visitas e de consentimento) e dos usuários (nome, usuário, função, registros de acesso).

1.3. **Finalidade única:** hospedar, operar, manter e dar suporte ao Serviço. É proibido qualquer outro uso, inclusive estatístico ou comercial próprio da OPERADORA.

## Cláusula 2 — Obrigações da OPERADORA

2.1. Tratar os dados **somente conforme as instruções documentadas** da CONTROLADORA (art. 39 da LGPD), que são as funções do Serviço e as solicitações por escrito do encarregado da CONTROLADORA.

2.2. Manter **sigilo** e garantir que só pessoas autorizadas e sob dever de confidencialidade acessem os dados, e só quando necessário para suporte ou manutenção.

2.3. Adotar **medidas de segurança** técnicas e administrativas (art. 46), no mínimo:
  a) criptografia em trânsito (HTTPS) e dos backups;
  b) senhas guardadas com algoritmo resistente (scrypt) e verificação em duas etapas para administradores;
  c) separação lógica dos dados de cada diocese;
  d) trilha de auditoria de acessos e alterações;
  e) cópias de segurança diárias com teste de restauração ao menos trimestral;
  f) atualização de segurança dos servidores.

2.4. Hospedar os dados **no Brasil**: [PROVEDOR, CIDADE]. Qualquer transferência internacional depende de autorização prévia e por escrito da CONTROLADORA.

2.5. **Suboperadores:** a OPERADORA usa [PROVEDOR DE HOSPEDAGEM] e [PROVEDOR DE BACKUP]. Incluir ou trocar suboperador exige aviso prévio de 30 dias, e a CONTROLADORA pode se opor de forma fundamentada.

2.6. **Apoiar a CONTROLADORA** no atendimento aos titulares (acesso, correção, eliminação, portabilidade) e em relatórios de impacto, sem custo adicional quando feito pelas funções do Serviço.

2.7. **Incidentes:** comunicar a CONTROLADORA em até **24 horas** depois de tomar conhecimento de incidente que envolva os dados, com as informações do Plano de resposta a incidentes, para que a CONTROLADORA possa comunicar a ANPD e os titulares no prazo legal.

## Cláusula 3 — Obrigações da CONTROLADORA

3.1. Garantir a base legal do tratamento, em especial o **consentimento** dos assistidos para dados de saúde, registrado no Serviço ou em termo assinado.

3.2. Nomear o **encarregado** (art. 41) e informar à OPERADORA.

3.3. Cadastrar os usuários, definir perfis de acesso e desativar contas de quem deixar a pastoral.

3.4. Definir os prazos de retenção no Serviço (regras de privacidade).

## Cláusula 4 — Fim do contrato

4.1. Encerrado o contrato, a OPERADORA entrega à CONTROLADORA, em até **30 dias** e em formato aberto (JSON/CSV), uma cópia completa dos dados, se solicitada.

4.2. Depois da entrega, ou em até **60 dias** se não houver pedido, a OPERADORA **elimina** os dados dos servidores e, no ciclo seguinte de expiração (até [PRAZO] dias), dos backups, e entrega declaração por escrito.

## Cláusula 5 — Auditoria e responsabilidade

5.1. A CONTROLADORA pode solicitar, uma vez por ano ou após incidente, informações e evidências das medidas de segurança.

5.2. Cada parte responde pelos danos que causar por descumprir a LGPD ou este acordo, nos termos dos arts. 42 a 45 da LGPD.

## Cláusula 6 — Contatos

- Encarregado da CONTROLADORA: [NOME, E-MAIL, TELEFONE]
- Responsável pela segurança na OPERADORA: [NOME, E-MAIL, TELEFONE]

[CIDADE], [DATA].

_________________________ CONTROLADORA  _________________________ OPERADORA
