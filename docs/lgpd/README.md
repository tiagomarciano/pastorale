# Documentos LGPD (modelos)

> **Modelos para adaptar, não pareceres jurídicos.** Antes de usar, revise com um advogado de confiança da Diocese.
> Os trechos entre colchetes, como `[NOME DA DIOCESE]`, precisam ser preenchidos.

| Documento | Para quem | Quando usar |
|---|---|---|
| [Política de privacidade](politica-de-privacidade.md) | Assistidos, famílias e voluntários | Publicar no site da Diocese e deixar impressa nas secretarias paroquiais |
| [Acordo de tratamento de dados (DPA)](acordo-de-tratamento-de-dados.md) | Diocese (controladora) e fornecedor do sistema (operador) | Anexo ao contrato de assinatura, assinado na implantação |
| [Plano de resposta a incidentes](plano-de-resposta-a-incidentes.md) | Equipe do sistema, encarregado (DPO) e Diocese | Guardar com a equipe; revisar uma vez por ano |
| Termo de consentimento | Assistido ou responsável | Impresso pelo próprio sistema: no cadastro, botão **Imprimir termo para assinatura** |

## Como o sistema já ajuda a cumprir

| Exigência da LGPD | Onde está no sistema |
|---|---|
| Base legal para dados de saúde (consentimento, art. 11, I) | Consentimento obrigatório no cadastro, com quem autorizou, forma e data |
| Revogação a qualquer momento (art. 8º, §5º) | Ficha → "Pessoa pediu para sair do acompanhamento" |
| Acesso e portabilidade (art. 18, II e V) | Ficha → Exportar (JSON) e Imprimir |
| Eliminação (art. 18, VI) | Ficha arquivada → Anonimizar; e a retenção automática |
| Registro das operações (art. 37) | Auditoria: quem abriu, alterou, exportou ou anonimizou |
| Segurança (art. 46) | Senhas com scrypt, bloqueio de tentativas, verificação em duas etapas, HTTPS, dados apagados do celular ao sair |
| Necessidade e minimização (art. 6º, III) | Cada agente vê só as suas comunidades; o celular guarda só esse recorte |
