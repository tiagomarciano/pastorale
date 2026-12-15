# Plano: atender várias dioceses

Hoje o sistema atende **uma diocese por instalação**. Este plano prevê como passar a atender **várias dioceses no mesmo sistema**, mantendo a regra já definida:

> **Uma diocese tem várias cidades; cada cidade tem várias paróquias; cada paróquia tem várias comunidades e pastorais.**

```
Plataforma (operador do sistema)
└── Diocese ─────────────── regras de privacidade, administradores diocesanos, auditoria
    └── Cidade
        └── Paróquia ────── Pároco, clero, mapa offline
            ├── Comunidades ── território no mapa, agentes vinculados
            │   └── Assistidos ── consentimento, visitas, pedidos ao Pároco
            └── Pastorais e serviços ── membros
```

Cada registro pertence a **uma única diocese**. Nada é compartilhado entre dioceses, a não ser a conta do operador da plataforma.

---

## 1. O que hoje assume "uma diocese só"

| Ponto | Como está | O que muda |
|---|---|---|
| Dados da diocese | um único registro em `meta` (`key = 'diocese'`) | tabela própria `dioceses`, uma linha por diocese |
| Regras de privacidade (retenção, duas etapas) | uma regra para o sistema todo (`meta 'privacy'`) | uma regra por diocese |
| Cidades | nome + UF únicos no sistema todo | únicos **dentro da diocese** (ver item 3) |
| Administrador | vê o banco inteiro | vê **só a sua diocese** |
| Auditoria, retenção, mapas offline | consultas sem filtro de diocese | sempre filtradas pela diocese |
| Dados de exemplo | ids fixos (`c1`…`c5`, `a1`…, `u1`…) | ids aleatórios, para criar exemplos em mais de uma diocese |
| Login | usuário único no sistema todo | **continua igual** (já atende ao "endereço único") |

---

## 2. Modelo de dados

### 2.1 Tabela nova `dioceses`

| Coluna | Uso |
|---|---|
| `id` | identificador |
| `name`, `bishop`, `address`, `phone`, `email` | os dados de hoje da aba **Diocese** |
| `status` | `ativa`, `suspensa` (inadimplência) ou `encerrada` |
| `settings` | JSON com as regras da diocese: retenção, auditoria, duas etapas, mapa |
| `created_at` | data de implantação |

### 2.2 Coluna `diocese_id` em todas as tabelas com dados

A diocese é anotada **em cada tabela**, e não só nas cidades. Assim, toda consulta filtra direto, sem depender de "subir" pela hierarquia, e o PostgreSQL consegue bloquear o acesso cruzado no próprio banco (Row-Level Security).

| Tabela | `diocese_id` vem de |
|---|---|
| `cities` | escolhida no cadastro |
| `parishes` | da cidade |
| `communities`, `ministries`, `clergy`, `basemaps` | da paróquia |
| `assistidos` | da comunidade |
| `visits`, `alerts`, `consents` | do assistido |
| `users` | da diocese onde a conta foi criada |
| `user_communities`, `ministry_members` | do usuário e da comunidade/pastoral (os dois precisam ser iguais) |
| `audit_log`, `sync_ops`, `sessions` | do usuário que agiu |

O servidor **preenche** o `diocese_id` sozinho, a partir do "pai" do registro. Ele **nunca** é aceito vindo da tela.

### 2.3 Cidades com o mesmo nome em dioceses diferentes

A cidade passa a ser única **por diocese** (`UNIQUE (diocese_id, name, uf)`). Isso é necessário porque uma cidade grande pode ter paróquias de dioceses diferentes. Por exemplo, a cidade de São Paulo tem paróquias da Arquidiocese de São Paulo e das dioceses de Santo Amaro, São Miguel Paulista e Campo Limpo. Nesse caso, cada diocese cadastra a "sua" São Paulo, com as suas paróquias.

---

## 3. Perfis de acesso

| Perfil | Vê | Pode |
|---|---|---|
| **Operador da plataforma** *(novo)* | a lista de dioceses e números de uso (quantas paróquias, usuários, assistidos) | criar, suspender e configurar dioceses e criar o primeiro administrador. **Não vê dados de assistidos.** |
| **Administrador diocesano** *(é o "Administrador" de hoje)* | toda a **sua** diocese | o que faz hoje, limitado à diocese |
| **Pároco** | a sua paróquia | igual a hoje |
| **Agente** | as suas comunidades | igual a hoje |

**Suporte técnico:** o operador **nunca** vê fichas de assistidos (decisão de nov/2026). Problemas em fichas são resolvidos pelo administrador diocesano.

---

## 4. Como o isolamento entre dioceses funciona

1. **No login,** a conta identifica a diocese. A sessão guarda o `diocese_id` e toda requisição já chega com ele.
2. **Todo acesso a dados** passa por um repositório criado para a diocese da sessão. Toda consulta inclui `diocese_id = ?`.
3. **Registro de outra diocese responde "não encontrado" (404),** e não "proibido". Assim, nem a existência do registro é revelada.
4. **Testes automáticos de isolamento:** duas dioceses de exemplo, e para **cada rota** da API um teste confirma que um usuário da diocese A não lê, não altera e não apaga nada da diocese B, nem adivinhando ids.
5. **No PostgreSQL,** uma segunda trava no próprio banco (Row-Level Security). O teste de hipótese de nov/2026 confirmou que ela funciona.

---

## 5. Login e aparência

- **Um único endereço** para todas as dioceses, como já decidido no plano SaaS. O usuário continua único na plataforma, e o login por e-mail é recomendado.
- **Depois de entrar,** o sistema mostra o nome da diocese. Opcionalmente também o brasão, que pode entrar depois.
- **A tela de login** é a mesma para todos e não lista dioceses.

---

## 6. Telas

| Tela | Para quem | O que mostra |
|---|---|---|
| **Dioceses** *(nova)* | operador | lista com situação e números de uso; **Nova diocese** (implantação assistida: dados da diocese, primeiro administrador, primeiras cidades); suspender ou reativar |
| **Diocese e paróquias** *(já existe, com abas)* | administrador diocesano | a mesma página de hoje, sempre da sua diocese |
| **Auditoria e regras de privacidade** *(já existem)* | administrador diocesano | da sua diocese; cada diocese define os próprios prazos e se exige duas etapas |
| Demais telas | todos | sem mudança visível |

---

## 7. Migração da instalação atual (Araruna / Diocese de Campo Mourão)

Automática na primeira inicialização da nova versão, como as migrações que o sistema já faz:

1. Cópia de segurança do banco.
2. Cria a diocese a partir do registro atual (`meta 'diocese'`) e as regras dela a partir de `meta 'privacy'`.
3. Preenche `diocese_id` em todas as tabelas com essa diocese.
4. Refaz a regra de cidade única (por diocese).
5. O administrador atual vira administrador **dessa** diocese, e a conta de operador da plataforma é criada à parte.

Para quem usa o sistema hoje, nada muda.

---

## 8. Etapas sugeridas

| Etapa | Entrega | Visível para o usuário? |
|---|---|---|
| **1. Base** (no SQLite) | tabela `dioceses`, `diocese_id` em tudo, repositório por diocese, migração automática, testes de isolamento com 2 dioceses | não: o sistema continua mostrando uma diocese |
| **2. Plataforma** | perfil operador, tela **Dioceses**, implantação de diocese nova, regras de privacidade por diocese | sim, para o operador |
| **3. Produção com várias dioceses** | já no SQLite (decisão de nov/2026), com os testes de isolamento; a trava no banco chega com o PostgreSQL. **Liberado com a etapa 2:** o operador já implanta dioceses. | sim |

A etapa 1 vale a pena **agora**: quanto mais o sistema cresce sem `diocese_id`, mais trabalhosa fica a mudança.

---

## 8.1 Etapa 1 — concluída (nov/2026)

- **Banco:**
  - tabela `dioceses`;
  - coluna `diocese_id` (com índice) em `cities`, `parishes`, `communities`, `ministries`, `clergy`, `basemaps`, `users`, `assistidos`, `visits`, `alerts`, `consents` e `audit_log`;
  - cidades únicas por diocese.
- **Tabelas sem a coluna:** os vínculos (`user_communities`, `ministry_members`), as sessões e a fila offline (`sync_ops`) ficaram sem ela. A diocese delas é sempre a da conta, e o servidor só liga uma conta a comunidades e pastorais da mesma diocese.
- **Gravação:** o comando SQL copia a diocese do registro "pai". Cidades, paróquias, clero e contas recebem a diocese de quem cadastra.
- **Leitura:** toda conta carrega a sua diocese, e todas as listas e buscas por id filtram por ela. Registro de outra diocese responde "não encontrado".
- **Regras de privacidade e retenção:** valem por diocese e ficam em `dioceses.settings`. A rotina diária roda a retenção de cada diocese com as regras dela.
- **Dados de demonstração:** pertencem à primeira diocese, que fica anotada em `meta 'first_diocese'`. "Restaurar dados" só mexe nela.
- **Migração automática:** os dados de `meta 'diocese'` e `meta 'privacy'` viram a primeira diocese, e todas as linhas recebem a diocese.
- **Nova diocese:** pode ser criada pela função `createDiocese` (em `src/seed.js`), com o primeiro administrador. A tela do operador, que vai usá-la, é a etapa 2.
- **Testes de isolamento:** ficam em `test/isolamento.test.js`. Uma segunda diocese é montada pela API e, para mais de 40 rotas, o teste confirma que a diocese A não lê, não altera, não apaga e não se liga a nada da diocese B (e vice-versa). **Toda rota nova entra nesse arquivo.**

## 8.2 Etapa 2 — concluída (nov/2026)

- **Perfil `operador`** (sem diocese). A conta inicial é criada na primeira execução (`PLATFORM_USERNAME`/`PLATFORM_PASSWORD`, padrão `operador`/`12345`, com troca de senha obrigatória).
- **O operador acessa só:** a área `/api/platform/*`, a própria conta (senha, duas etapas) e a sua carga inicial vazia. Qualquer rota de dados de diocese responde 403 (`platform_only`). Contas de diocese, inclusive o administrador, recebem 403 na área da plataforma.
- **Tela Dioceses:**
  - totais e busca por diocese, qualquer bispo (diocesano, auxiliar, emérito…) ou administrador; cada diocese guarda vários bispos na tabela `bishops`;
  - filtro por situação;
  - cartões com números de uso e os administradores.
- **Nova diocese:**
  - dados da diocese;
  - primeiro administrador, com senha provisória gerada (pode trocar);
  - primeiras cidades.
  As credenciais aparecem uma única vez, com botão de copiar.
- **Página da diocese, em abas:**
  - **Dados e situação:** ativa, suspensa ou encerrada, com motivo;
  - **Administradores:** criar, gerar senha provisória, desligar duas etapas, desativar ou reativar;
  - **Uso:** só números.
- **Diocese suspensa ou encerrada:** ninguém dela entra. Quem já estava conectado recebe o aviso na próxima ação e volta ao login. Reativar libera de novo, sem perder nada.
- **Auditoria:** toda ação do operador fica registrada na auditoria da própria diocese, com o rótulo "Plataforma: …", e o administrador diocesano vê o que a plataforma fez.
- **Testes:** `test/plataforma.test.js` cobre o bloqueio nos dois sentidos, a ausência de dados de pessoas atendidas na lista, a implantação, a suspensão e o cuidado com os administradores.

## 9. Decisões tomadas (nov/2026)

| Tema | Decisão | Consequência |
|---|---|---|
| Quando liberar várias dioceses | **Já no SQLite** | O isolamento depende só da aplicação até o PostgreSQL. Por isso, os **testes de isolamento entre dioceses (item 4) são obrigatórios**: cada rota nova só entra com o teste dela. No PostgreSQL entra a segunda trava (Row-Level Security). |
| Pessoa em mais de uma diocese | **Uma conta por diocese** | Cada conta pertence a uma única diocese; quem atua em duas tem duas contas (usuários diferentes). |
| Nível acima da diocese | **Deixar para depois** | A diocese é o nível mais alto. Nada de província ou regional agora. |
| Operador e dados pessoais | **Nunca** | O operador vê só números de uso. Não existe "acesso de suporte": problemas em fichas são resolvidos pelo administrador diocesano. O item "acesso temporário" do item 3 sai do plano. |

Com isso, a etapa 3 do item 8 vira simplesmente **liberar a criação de dioceses novas** assim que as etapas 1 e 2 estiverem prontas e testadas.
