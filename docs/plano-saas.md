# Plano SaaS — Pastoral da Saúde

Documento de planejamento para transformar o sistema atual (uma instalação por diocese) em um serviço por assinatura que atende várias dioceses na mesma plataforma.

## 1. Decisões tomadas

| Tema | Decisão | Consequência principal |
|---|---|---|
| Cliente (inquilino) | **Cada diocese** | A diocese contrata; dentro dela ficam cidades, paróquias e comunidades (como o sistema já funciona). Uma paróquia avulsa entra como "diocese de uma paróquia só". |
| Isolamento dos dados | **Banco compartilhado** | Toda tabela ganha `tenant_id` (a diocese); o PostgreSQL bloqueia o acesso cruzado com Row-Level Security. |
| Banco | **SQLite até concluir o projeto; PostgreSQL depois** | O desenvolvimento segue no SQLite (`node:sqlite`). A migração para PostgreSQL (`pg`, migrações versionadas, RLS) fica para quando o produto estiver completo e antes de entrar a 2ª diocese. Teste de hipótese (nov/2026) confirmou que o mesmo SQL roda nos dois com uma camada comum. |
| Endereço | **Endereço único** (ex.: `app.pastoralsaude.com.br`) | O login identifica a diocese; **o nome de usuário passa a ser único na plataforma inteira** (recomendo login por e-mail). |
| Escala | ~2 dioceses no 1º ano, ~5 em 3 anos | Um único servidor dá conta com folga; nada de Kubernetes, filas ou microsserviços. |
| Uso em campo | **Offline essencial** | O app vira PWA instalável que guarda visitas no celular e sincroniza quando houver sinal. |
| Hospedagem | **Provedor barato** | Recomendação: VPS barata **com datacenter em São Paulo** (ver seção 8). |
| Cobrança | **Mensalidade por plano, via gateway brasileiro** | Integração com Asaas (boleto, Pix, cartão, assinatura recorrente, NFS-e). |
| Entrada de clientes | **Implantação assistida** | Painel interno da plataforma para cadastrar a diocese, o plano e o primeiro administrador. |
| Equipe | **Pequena (2 a 4 pessoas)** | Arquitetura simples, tudo num repositório, deploy automatizado. |
| LGPD | **Consentimento registrado no sistema** | Ficha do assistido com registro do consentimento, exportação e exclusão a pedido. |

## 2. Visão geral da arquitetura

```
                 ┌──────────────── VPS (São Paulo) ─────────────────┐
 Navegador/PWA ─▶│ Caddy (HTTPS) ─▶ App Node (Express)  ─▶ PostgreSQL │
 (offline-first) │                    │   └─ worker (tarefas)         │
                 └────────────────────┼──────────────────────────────┘
                                      ├─▶ Asaas (cobrança, webhooks)
                                      ├─▶ E-mail transacional (convites, senha)
                                      └─▶ Armazenamento de objetos (backups criptografados)
```

- **Um repositório, um servidor**, implantado com Docker Compose: `caddy`, `app`, `worker`, `postgres`.
- **Dois ambientes:** produção e homologação (pode ser uma VPS menor ou o mesmo servidor com outro banco).
- O código atual é aproveitado: as regras de negócio (`domain.js`), as rotas (`app.js`) e os testes continuam; muda a camada de dados e entra o `tenant_id`.

## 3. Multi-inquilino (multi-tenant)

> Detalhamento do modelo com várias dioceses (tabela `dioceses`, `diocese_id` em cada tabela, perfil de operador, migração e etapas): [plano-multi-diocese.md](plano-multi-diocese.md).

### 3.1 Modelo de dados
- Nova tabela `tenants` (a diocese): nome, CNPJ, situação (`implantacao`, `ativa`, `em_atraso`, `somente_leitura`, `suspensa`, `cancelada`), plano, datas.
- **Todas as tabelas de negócio** recebem `tenant_id NOT NULL`: cidades, paróquias, comunidades, usuários, assistidos, visitas, alertas, clero, pastorais, membros, sessões.
- Restrições de unicidade passam a incluir `tenant_id` (ex.: nome de comunidade único **por paróquia dentro da diocese**). Exceção: o login (e-mail) é único na plataforma, porque o endereço é único.
- O dado "diocese" que hoje fica em `meta('diocese')` vira a própria linha de `tenants`.

### 3.2 Isolamento em duas camadas
1. **Aplicação:** toda consulta passa pelo `tenant_id` da sessão (o escopo por paróquia/comunidade que já existe continua por cima).
2. **Banco (Row-Level Security):** cada tabela tem uma política `tenant_id = current_setting('app.tenant_id')`. A aplicação abre a transação com `SET LOCAL app.tenant_id = ...`. Mesmo que um código esqueça o filtro, o banco não devolve dados de outra diocese.
3. **Teste automático obrigatório:** para cada rota, um teste com dois inquilinos garante que um não lê nem altera o outro (estender os testes atuais de isolamento entre paróquias).

### 3.3 Papéis
| Papel | Onde | Pode |
|---|---|---|
| **Operador da plataforma** (vocês) | painel interno, fora das dioceses | criar diocese, mudar plano/situação, ver faturamento, suporte com "entrar como" **registrado em auditoria** |
| Administrador diocesano | dentro da diocese | o que o "administrador" faz hoje (cidades, paróquias, usuários) |
| Pároco / Agente | dentro da diocese | como hoje |

O operador **não** vê fichas de assistidos por padrão; o acesso de suporte é temporário, pedido pela diocese e auditado.

## 4. Implantação assistida (onboarding)

Painel interno `/plataforma`:
1. Cadastrar a diocese (dados, CNPJ, contato, plano, dia de vencimento).
2. Criar o administrador diocesano por **convite por e-mail** (link com validade; ele mesmo define a senha).
3. Importar dados iniciais por **planilha** (paróquias, comunidades, agentes, assistidos) com pré-visualização e relatório de erros.
4. Checklist de implantação: estrutura cadastrada, territórios desenhados, agentes treinados, consentimentos coletados.
5. **Migração da instalação atual** (Araruna / Diocese de Campo Mourão) como primeiro inquilino: script que lê o SQLite atual e grava no PostgreSQL com o `tenant_id` novo.

## 5. Planos e cobrança

### 5.1 Planos (valores a definir)
| Item | Exemplo de limite por plano |
|---|---|
| Paróquias | 5 / 20 / ilimitado |
| Assistidos ativos | 500 / 3.000 / ilimitado |
| Usuários | ilimitado (não cobrar por agente incentiva o uso) |
| Recursos | mapa offline, relatórios avançados, domínio próprio (planos maiores) |

Tabelas: `plans` (limites e preço) e `subscriptions` (inquilino, plano, situação, próximo vencimento, id no gateway).

### 5.2 Gateway: Asaas
- Recomendado por ser brasileiro e cobrir **boleto, Pix e cartão**, **assinaturas recorrentes**, **webhooks** e **emissão de NFS-e** no mesmo serviço. Alternativas equivalentes: Iugu, Mercado Pago.
- Fluxo: ao ativar a diocese, o sistema cria o cliente e a assinatura no Asaas; os **webhooks** (`PAYMENT_CONFIRMED`, `PAYMENT_OVERDUE`…) atualizam `subscriptions`.
- Webhooks **idempotentes** (guardar o id do evento) e conferidos pelo token do Asaas.

### 5.3 Inadimplência (régua)
| Atraso | Situação | Efeito |
|---|---|---|
| 0–10 dias | `em_atraso` | aviso para o administrador diocesano |
| 11–30 dias | `somente_leitura` | consulta liberada; cadastros e visitas bloqueados |
| 30+ dias | `suspensa` | acesso bloqueado, **dados preservados** |
| cancelamento | `cancelada` | exportação entregue à diocese; exclusão após prazo contratual |

Os dados de assistidos **nunca** são apagados por falta de pagamento sem aviso e exportação.

## 6. Offline-first (PWA)

> **Já implementado no SQLite (nov/2026):** PWA instalável, abertura sem internet, cópia do escopo em IndexedDB, fila com UUID e `POST /api/sync` idempotente, recusas visíveis ao agente, apagar dados ao sair. Mapa offline por paróquia também pronto (traços OSM via Overpass, guardados no IndexedDB). **Falta:** sincronização incremental (`GET /sync?desde=`); hoje a carga é completa a cada sincronização.

O agente precisa registrar visitas em zona rural e hospitais sem sinal.

- **PWA instalável** (manifest + service worker): a tela abre sem internet.
- **Dados locais em IndexedDB**, apenas do **escopo do agente** (suas comunidades), nunca a diocese inteira.
- **Fila de operações**: cada visita/cadastro feito offline ganha um **UUID gerado no aparelho** e entra numa fila; ao voltar o sinal, a fila é enviada para `POST /sync`. O UUID garante que um reenvio não duplique.
- **Conflitos:** visitas são só acréscimo (não conflitam). Edição de cadastro usa "última gravação vence" com aviso quando o servidor tinha versão mais nova. Pedidos de Unção feitos offline geram o alerta ao Pároco assim que sincronizam.
- **Atualização:** `GET /sync?desde=<cursor>` devolve só o que mudou (colunas `updated_at` e marcação de exclusão).
- **Mapa offline:** baixar, por paróquia, os dados do OpenStreetMap e desenhar o mapa no aparelho, **a mesma técnica já usada na prévia publicada** (sem depender de servidor de imagens, que proíbe guardar imagens para uso offline).
- **Segurança no aparelho:** sessão offline válida por prazo limitado (ex.: 30 dias sem sincronizar exige novo login); "Sair" apaga os dados locais.

## 7. LGPD

> **Já implementado (nov/2026):** consentimento obrigatório no cadastro (pendente nos antigos), revogação, exportação JSON/impressão, anonimização, trilha de auditoria (ver/alterar/exportar, inclusive ações feitas offline) e página de consulta. Também prontos: retenção automática configurável, verificação em duas etapas (obrigatória opcional para gestores), termo de consentimento imprimível e modelos de política de privacidade, DPA e plano de incidentes (`docs/lgpd/`). **Falta:** revisão jurídica dos modelos, nomeação do encarregado e backups criptografados na hospedagem.

- **Papéis:** a diocese é a **controladora** dos dados; vocês são a **operadora**. Precisa de **contrato de tratamento de dados (DPA)** com cada diocese e de um **encarregado (DPO)** nomeado.
- **Base legal:** dados de saúde são sensíveis (art. 11). O cadastro do assistido ganha:
  - registro do **consentimento** (quem autorizou: o próprio assistido ou responsável legal, data, forma — assinatura em papel digitalizada ou aceite registrado pelo agente);
  - finalidade descrita (acompanhamento pastoral e de visitas).
- **Direitos do titular:** exportar a ficha (PDF/JSON), corrigir, revogar o consentimento e **excluir/anonimizar** (as estatísticas continuam, sem identificar a pessoa).
- **Retenção:** assistido arquivado há mais de X anos (definir com a diocese) é anonimizado automaticamente.
- **Auditoria:** registro de quem **viu** e quem **alterou** cada ficha (tabela `audit_log`), consultável pelo administrador diocesano.
- **Segurança:** HTTPS, disco e backups criptografados, 2FA para administradores e operadores, senhas com scrypt (já existe), bloqueio de tentativas (já existe).
- **Incidentes:** procedimento escrito de resposta e comunicação à ANPD e às dioceses.
- **Hospedagem:** com servidor no Brasil não há transferência internacional; fora do Brasil é preciso cláusula contratual específica.

## 8. Hospedagem e custos (ordem de grandeza — confirmar preços)

| Item | Sugestão | Custo mensal aproximado |
|---|---|---|
| VPS de produção (2–4 vCPU, 4–8 GB) | **Vultr São Paulo** ou **Magalu Cloud** (dados no Brasil) | R$ 100 – 250 |
| VPS de homologação | a menor do mesmo provedor | R$ 30 – 60 |
| Backups (objeto, criptografados) | Backblaze B2, Cloudflare R2 ou o armazenamento do próprio provedor | R$ 5 – 30 |
| E-mail transacional | Brevo ou Amazon SES | R$ 0 – 50 |
| Domínio `.com.br` | Registro.br | ~R$ 40 / ano |
| Gateway | Asaas | por transação (boleto/Pix/cartão) |
| **Total** | | **≈ R$ 150 – 400 / mês** |

Hetzner, Contabo e DigitalOcean são mais baratos, mas não têm datacenter no Brasil.

**Backups:** `pg_dump` diário + arquivamento contínuo do WAL (wal-g ou pgBackRest) para o armazenamento de objetos, com **teste de restauração mensal** (um backup que nunca foi restaurado não é backup).

## 9. Operação

- **Deploy:** GitHub Actions roda os testes e publica a imagem; o servidor atualiza com `docker compose pull && up` (ou Kamal).
- **Migrações versionadas** do banco (ex.: node-pg-migrate ou Kysely migrations), executadas no deploy.
- **Monitoramento:** Uptime Kuma (disponibilidade), GlitchTip ou Sentry (erros), alerta de disco e de backup atrasado.
- **Suporte:** canal por diocese (e-mail/WhatsApp), base de ajuda curta para agentes, acesso de suporte auditado.

## 10. Mudanças no código atual

| Hoje | Alvo |
|---|---|
| `node:sqlite` (arquivo) | PostgreSQL com `pg` + Kysely (consultas tipadas) e RLS |
| Diocese em `meta('diocese')` | tabela `tenants` |
| Login por usuário | login por **e-mail**, único na plataforma; convite por e-mail; recuperação de senha |
| Frontend num HTML só | mesmo app, dividido em módulos com build (Vite) para virar PWA |
| Sem offline | IndexedDB + fila + `/sync` |
| Sem cobrança | `plans`, `subscriptions`, integração Asaas |
| Sem auditoria | `audit_log` de leitura e alteração de fichas |
| 32 testes de API | + testes de isolamento entre dioceses e de sincronização |

## 11. Roteiro sugerido (equipe de 2–4 pessoas; estimativas aproximadas)

| Fase | Entrega | Duração estimada |
|---|---|---|
| **0. Fundação** | PostgreSQL, `tenant_id` + RLS, migrações, login por e-mail, deploy na VPS com HTTPS e backups | 3–4 semanas |
| **1. Plataforma** | painel do operador, cadastro de diocese, convites, importação por planilha, migração de Araruna | 2–3 semanas |
| **2. LGPD** | consentimento, exportar/excluir, auditoria, retenção, 2FA, DPA e política de privacidade | 2–3 semanas |
| **3. Offline** | PWA, IndexedDB, fila e `/sync`, mapa offline por paróquia | 4–6 semanas |
| **4. Cobrança** | planos, assinaturas Asaas, webhooks, régua de inadimplência, NFS-e | 2–3 semanas |
| **5. Piloto** | 1ª diocese em produção, ajustes, documentação de suporte | 3–4 semanas |

> **Decisão (nov/2026):** o projeto será concluído no SQLite e a migração para o PostgreSQL acontece no futuro. Até lá, para baratear essa migração, o código novo deve preferir SQL portável: `CURRENT_TIMESTAMP` em vez de `datetime('now')`, `INSERT … ON CONFLICT` em vez de `INSERT OR IGNORE/REPLACE`, `CASE WHEN` em vez de `SUM(coluna_booleana)` e `GROUP BY` completo. ~~Enquanto o banco for SQLite, cada instalação atende uma única diocese.~~ **Revisto em nov/2026:** várias dioceses já no SQLite, com isolamento pela aplicação e testes de isolamento obrigatórios; a trava no banco (RLS) entra com o PostgreSQL. Ver [plano-multi-diocese.md](plano-multi-diocese.md).

A ordem acima coloca o isolamento entre dioceses e a LGPD antes de qualquer cliente novo entrar. A cobrança pode ser manual durante o piloto, se for preciso adiantar.

## 12. Decisões ainda em aberto

1. Valores e limites de cada plano; haverá período de teste ou desconto de implantação?
2. Login por **e-mail** (recomendado) ou nome de usuário? Agentes sem e-mail precisam de alternativa (ex.: telefone + código)?
3. Uma pessoa pode atuar em **duas dioceses** com a mesma conta? (Com endereço único, hoje seriam duas contas.)
4. Prazo de retenção de assistidos arquivados e de dados após cancelamento.
5. Quem será o encarregado (DPO) e quem redige o contrato de tratamento de dados.
6. Provedor final (Vultr SP, Magalu Cloud ou outro) após comparar preços atuais.
7. Nome do produto e domínio.
