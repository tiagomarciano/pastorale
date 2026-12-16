# Pastorale · Backend

> *A presença da Igreja junto a quem mais precisa.* Sistema de acompanhamento da Pastoral da Saúde.

API e servidor do sistema de controle de visitas a enfermos da Paróquia Santo Antônio (Araruna/PR).
Substitui o `localStorage` do protótipo por um banco central, com login por usuário e senha, perfis de acesso e escopo por comunidade.

- **Node.js ≥ 22.13** + **Express** — única dependência
- **SQLite** com o módulo nativo `node:sqlite` (nada para compilar; um arquivo `data/pastoral.db`)
- Serve o frontend (`public/index.html`) na mesma origem, sem configurar CORS

## Como rodar

```bash
npm install
```

```bash
npm run demo        # dados e usuários fictícios, troca rápida de perfil
```

```bash
npm start           # produção: banco vazio, login obrigatório
```

Abra `http://localhost:3000`.

- **Produção (`npm start`)**: não existe senha padrão. Na primeira execução o administrador (`admin.cm`) e o operador da plataforma (`operador`) são criados com uma **senha provisória sorteada**, mostrada **uma vez no terminal**. Para escolher a senha inicial, defina `ADMIN_PASSWORD` / `PLATFORM_PASSWORD` no `.env` (mín. 8 caracteres e não óbvia; senha fraca é ignorada e sorteada).
- **Demonstração (`npm run demo`)**: `admin.cm` e `operador` com senha `12345`.
- Em qualquer caso a senha inicial é **provisória**: ao entrar, a pessoa **precisa criar a própria senha** antes de usar o sistema (o servidor só libera "trocar senha" e "sair" até lá).
- O login antigo `admin` foi renomeado para `admin.cm` (bancos antigos são migrados com a mesma senha). Reiniciar o servidor **não** volta a senha.

No modo demonstração também existem `pe.valdecirliss` (Pároco), `maria`, `joao` e `lucia` (senha `1234`), e a tela de login mostra atalhos para preenchê-los. O modo demonstração permite **trocar de perfil sem senha**: nunca use com dados reais — o servidor recusa `DEMO_MODE=1` junto com `NODE_ENV=production` e avisa no terminal quando está ligado.

**Estilos e bibliotecas (sem CDN):** o CSS do Tailwind, o Leaflet, os ícones (Lucide) e o gerador de QR code ficam em `public/vendor/` e são servidos pelo próprio sistema. Depois de mudar classes em `public/index.html`, gere o CSS de novo:

```bash
npm run build:css
```

(`npm run vendor` recopia as bibliotecas de `node_modules` e gera o CSS; o tema fica em `styles/tailwind.config.js` e as classes próprias em `styles/app.css`.)

## Publicar na internet (Vercel + Supabase)

O mesmo servidor roda na Vercel com o banco no Postgres do Supabase: basta `DATABASE_URL` (sem ela, continua o SQLite local).
Passo a passo — criar o banco, copiar os dados do computador atual com `npm run migrar:supabase`, importar o repositório
na Vercel e as variáveis de ambiente — em **[docs/deploy-vercel-supabase.md](docs/deploy-vercel-supabase.md)**.

## Diocese, cidades, paróquias e comunidades

O sistema atende **várias paróquias** de uma diocese, de forma hierárquica:

```
Diocese ─┬─ Cidade ─┬─ Paróquia ─┬─ Comunidades (território, agentes, assistidos)
         │          │            ├─ Clero (pároco, vigários, diáconos)
         │          │            └─ Pastorais e serviços
         │          └─ Paróquia …
         └─ Cidade …
```

**Quem vê o quê**

| Perfil | Vê e gerencia |
|---|---|
| Administrador | a diocese inteira; escolhe no menu lateral a **paróquia em foco** (ou "Todas as paróquias") |
| Pároco | só a sua paróquia: comunidades, agentes, assistidos, clero e pastorais |
| Agente | só as comunidades a que está vinculado |

**Administração → Paróquias**
- Administrador: dados da diocese (bispos — diocesano, coadjutor, auxiliares, administrador apostólico e eméritos —, cúria, contatos), cidades (incluir, renomear, excluir as vazias) e paróquias de cada cidade.
- Ao escolher a cidade ou digitar o endereço da matriz, o mapa vai sozinho até lá (o resultado só é aceito se estiver no Brasil e na cidade escolhida; senão o sistema avisa para marcar no mapa). Na prévia publicada, a busca usa as ruas embutidas de Araruna.
- Página de cada paróquia: nome, padroeiro(a), endereço, contatos, **localização da matriz** no mapa (centro dos mapas da paróquia e referência da área dos territórios), **comunidades da paróquia** e **clero** (um pároco ativo por paróquia; vigários e diáconos; histórico de períodos encerrados).
- O Pároco vê "Paróquia" no menu e edita a própria paróquia (não muda a cidade).
- Para dar acesso a um Pároco, crie a conta em **Usuários** com o perfil Pároco e escolha a paróquia dele.

Comunidades, pastorais e contas de Pároco criadas pelo administrador pedem a paróquia; as criadas por um Pároco vão para a paróquia dele. Comunidades e pastorais podem ter o mesmo nome em paróquias diferentes.

Bancos da versão de paróquia única são migrados automaticamente: os dados atuais viram a primeira cidade/paróquia (Araruna).


A página **Diocese e paróquias** (administrador) tem as abas **Cidades e paróquias** (aberta ao entrar, com o número de paróquias), **Diocese** (dados da diocese) e **Nova cidade**; depois de adicionar uma cidade, a lista volta a aparecer. A página de cada paróquia é organizada em **abas**: **Dados da paróquia** (identificação e localização da matriz), **Comunidades**, **Clero** e **Secretaria**, com contadores. Trocar de aba não perde o que foi digitado em Dados; a aba aberta continua a mesma depois de salvar o clero; as setas do teclado navegam entre as abas. Paróquia nova mostra só os dados; as outras abas aparecem depois de cadastrar.

**Várias dioceses (etapa 1):**
- Cada registro pertence a uma diocese, e cada conta enxerga só a sua. Uma conta de uma diocese recebe "não encontrado" para qualquer registro de outra.
- A mesma cidade pode existir em dioceses diferentes.
- As regras de privacidade (retenção e duas etapas) valem por diocese.
- A instalação atual vira a primeira diocese automaticamente.
- **Operador da plataforma** (etapa 2), conta `operador` / `12345` na primeira execução (mude com `PLATFORM_USERNAME` / `PLATFORM_PASSWORD`):
  - implanta dioceses: dados, primeiro administrador com senha provisória, primeiras cidades;
  - suspende, encerra ou reativa dioceses;
  - cria administradores, gera senha provisória, desliga duas etapas, desativa contas;
  - vê só números de uso. **Nunca acessa fichas, visitas, usuários comuns nem a auditoria das dioceses.**
- Cada ação do operador aparece na auditoria da diocese afetada.
- Diocese suspensa ou encerrada: ninguém dela entra.
- Os testes de isolamento ficam em `test/isolamento.test.js`.

**Cidades conferidas no IBGE:**
- Ao cadastrar uma cidade, o nome é conferido na lista oficial de municípios (`src/data/municipios.json`: 5.570 municípios com coordenadas, dados do IBGE via github.com/kelvins/municipios-brasileiros, licença MIT).
- O sistema corrige a grafia (ex.: "maringa" vira "Maringá"). Se o nome não existir, sugere os mais parecidos.
- O campo de cidade mostra a lista oficial da UF enquanto se digita.
- Com as coordenadas, o mapa abre na cidade certa mesmo sem paróquia cadastrada, sem depender de serviço de busca. Isso vale também na prévia e sem internet.
- As cidades já cadastradas recebem as coordenadas automaticamente.

**Mapa de cada cidade:**
- Ao cadastrar uma cidade, o servidor baixa sozinho o mapa dela em segundo plano: ruas, rios, praças e parques numa área de cerca de 11 × 12 km em volta das coordenadas do IBGE, pela Overpass API, um download por vez.
- Cidades antigas sem mapa entram na fila quando o servidor inicia.
- Na página Diocese e paróquias, cada cidade mostra "baixando mapa…", "mapa baixado" ou o botão "baixar mapa".
- Os celulares guardam os mapas das cidades das suas paróquias. Com eles:
  - o mapa é desenhado sem internet;
  - a busca de endereço funciona pelos nomes das ruas e praças quando os serviços de busca não respondem ou não há sinal. O resultado é aproximado: o trecho da rua mais perto do centro, sem o número.
- Para desligar: `CITY_MAPS=0`.
- **Mapa do estado inteiro (Paraná)**: quando as imagens do mapa não carregam (prévia publicada, aparelho sem internet ou servidores de mapa fora do ar), o sistema desenha o estado inteiro: contorno, limites dos 399 municípios com os nomes (os da diocese em destaque), rodovias federais e estaduais com o número (BR-376, PR-317…) e os grandes rios. Os nomes aparecem conforme o zoom, sem se sobrepor; nas cidades com mapa detalhado, as ruas aparecem por cima ao aproximar. O arquivo `public/maps/estado-PR.json` (~1,4 MB) é baixado uma vez e fica guardado no aparelho (continua lá depois de sair da conta, pois não tem dados pessoais). Para gerar de novo ou incluir outro estado: `npm run mapa:estado` (fontes: malhas territoriais do IBGE e © colaboradores do OpenStreetMap; os downloads ficam em `preview/osm-cache/`). Atrás de proxy, rode com `NODE_USE_ENV_PROXY=1`.
- **Na prévia publicada**, que não pode acessar serviços de mapa, os mapas vêm embutidos: Araruna, Maringá, Sarandi, Paiçandu, Campo Mourão, Campina da Lagoa, Peabiru, Mamborê e Goioerê (`preview/cities.json`; baixe com `npm run preview:osm`).
### Data de fundação da paróquia

O cadastro da paróquia tem **Data de fundação** (dd/mm/aaaa, opcional), na mesma linha de Padroeiro(a) e Festa do padroeiro. A tela mostra "Fundada há 63 anos (8 de dezembro de 1962)"; datas inexistentes, no futuro ou antes de 1500 são recusadas. API: `foundedAt` (`AAAA-MM-DD`; aceita `dd/mm/aaaa` na entrada).

### Festa do padroeiro

A paróquia (ao lado de "Padroeiro(a)") e cada comunidade (com o próprio padroeiro, opcional) têm o campo **Festa do padroeiro**, em **dia e mês** (dd/mm), porque a festa se repete todo ano. A tela mostra "Todo ano, em 13 de junho"; datas impossíveis (ex.: 31/02) são recusadas. No banco e na API o valor é `patronFeast` no formato `MM-DD` (aceita também `dd/mm` na entrada).

### Secretaria da paróquia

A ficha da paróquia tem a aba **Capelas**: além da igreja matriz, cada paróquia cadastra as suas capelas (nome, comunidade opcional, padroeiro(a), festa do padroeiro em dd/mm, endereço e **localização no mapa**, marcada tocando no mapa, arrastando o marcador ou com "Localizar" pelo endereço). Alterar, desativar (sai do mapa sem apagar) e remover. Quem cadastra: administração da paróquia (clero e secretaria) e o administrador da diocese. As capelas ativas aparecem no **Mapa Territorial** (camada Igrejas) com pino próprio: a **igreja matriz** tem o pino grande dourado com o desenho da igreja; cada **capela**, um pino azul menor com a cruz, com padroeiro, festa e comunidade no cartão; um templo da busca do OpenStreetMap a menos de 80 m de uma capela cadastrada é trocado por ela. API: `GET/POST /api/parishes/:id/chapels` `{ name, communityId?, patron?, patronFeast?, address?, lat, lng }`, `PATCH/DELETE /api/chapels/:id`; a carga inicial traz `chapels` (ativas) e `GET /api/parishes/:id` traz `chapels` (todas).

A ficha da paróquia tem a aba **Secretaria**: as contas de quem administra o sistema pela paróquia (função Secretário(a), acesso de administração da paróquia: comunidades, pastorais e serviços, usuários, assistidos e o painel da paróquia). O administrador da diocese ou o Pároco da paróquia criam a conta (nome, gênero e contato opcionais, usuário e senha provisória, mostrada uma única vez), geram nova senha provisória, editam e desativam/reativam. A secretaria vê a lista, mas não cria nem altera outras contas de gestão. API: `POST /api/parishes/:id/secretaria` `{ name, username, password, phone?, email?, gender? }`.

### Contato e endereço da paróquia

O cadastro da paróquia tem **Telefone**, **WhatsApp** e **E-mail** da secretaria (na mesma linha) e o **endereço da igreja matriz em campos separados**: logradouro, número, bairro, complemento (opcional), CEP e ponto de referência (opcional). **Cidade e estado vêm da cidade da paróquia** (campos só de leitura, que acompanham a troca de cidade). O texto completo continua em `address`, montado dos campos (ex.: "Avenida Brasil, 500 - Centro, Peabiru/PR - CEP 87250-000"), e "Localizar pelo endereço" usa logradouro, número e bairro dentro da cidade. Paróquias antigas com endereço em texto único mostram o texto anterior até os campos serem preenchidos. API: `POST/PATCH /api/parishes` aceitam `whatsapp` e `addrStreet`, `addrNumber`, `addrDistrict`, `addrComplement`, `addrZip`, `addrReference`; a resposta traz `addressParts`.

### Endereço da cúria (diocese)

**Bispos** ficam numa aba própria do cadastro da diocese (Estrutura › Diocese), mantida só pelo administrador da diocese. Cada bispo tem nome, função e as datas (dd/mm/aaaa, opcionais): **nascimento**, **ordenação sacerdotal**, **ordenação episcopal** e **data de posse** (antigo "Desde"). O servidor confere a ordem (nascimento → sacerdotal → episcopal → posse) e recusa datas no futuro. API (em `bishops[]`): `birthDate`, `priestlyOrdination`, `episcopalOrdination`, `since`.

A tela da diocese é organizada em blocos separados por linhas: **nome e bispos** · **contato da cúria** (Telefone, WhatsApp e E-mail na mesma linha, com o número formatado ao digitar; WhatsApp opcional, com DDD — API: `whatsapp`) · **endereço**.

Em **Estrutura › Diocese** (administrador) e na ficha da diocese da **plataforma** (operador), o endereço segue o mesmo padrão do cadastro de usuário, em campos separados: logradouro, número, bairro, complemento (opcional), cidade, estado, CEP e ponto de referência (opcional). A cidade é sugerida e conferida na lista do IBGE (grava a grafia oficial). Tudo em branco é aceito; começou a preencher, os campos com * são obrigatórios. O texto completo ("Rua…, 123 - Bairro, Cidade/UF - CEP …") é montado sozinho para os resumos. Endereços antigos (texto único) aparecem como referência até serem preenchidos nos campos novos. API: `addrStreet`, `addrNumber`, `addrDistrict`, `addrComplement`, `addrCity`, `addrUf`, `addrZip`, `addrReference` em `PUT /api/diocese` e `POST/PATCH /api/platform/dioceses`; a resposta traz `addressParts`.

## Pastorais e serviços

Em **Administração → Pastorais** (Pároco e administradores) a paróquia cadastra suas pastorais, serviços e movimentos — por exemplo **Pastoral da Saúde** (agentes que visitam os enfermos), **Ministros Extraordinários da Sagrada Comunhão** (serviço) e **Pastoral da Criança** (agentes que visitam as crianças).

- Cada uma tem nome, tipo (pastoral, serviço ou movimento), público atendido, missão, cor, coordenação e situação (ativa/inativa).
- **Membros:** inclua ou remova os agentes que participam; uma pessoa pode estar em várias. Quem coordena entra automaticamente como membro e não pode ser removido sem trocar a coordenação.
- Lista com busca, filtros (tipo; ativas, inativas, sem membros, sem coordenação) e modos grade/lista.
- As pastorais de cada pessoa aparecem em **Usuários** e em **Minha conta**.

## Menu lateral recolhível

No computador, o botão no topo do menu lateral recolhe o menu deixando só os ícones (o nome aparece ao passar o mouse e as pendências viram um número sobre o ícone). A escolha fica salva no aparelho.

## Comunidades e territórios

Pároco e administrador cadastram as comunidades na página **Administração → Comunidades** (menu lateral), pelo botão **Territórios** na tela do mapa ou em **Minha conta** no celular. Comunidades e Usuários são páginas como o Painel e o Mapa: lista, página de cadastro/edição e seta para voltar.

Cada comunidade tem nome, nome curto (usado no mapa e nos filtros), cor, indicação de zona rural e o **território desenhado no mapa**:

- toque no mapa para marcar os cantos do contorno, em ordem;
- arraste um ponto numerado para ajustar; toque no **+** entre dois pontos para inserir outro;
- selecione um ponto e use **Apagar ponto** (ou a tecla Delete); **Desfazer** (Ctrl+Z) volta o último passo;
- **Começar com retângulo** cria um contorno inicial para só arrastar os cantos; a busca leva o mapa até uma rua ou bairro.

Enquanto você desenha, o painel mostra a área em km², quantos assistidos ficam dentro e avisa se o contorno se cruza (formato de "8"), se invade outra comunidade (pontos na divisa não contam) ou se deixou de fora assistidos que já eram dela. O território é usado para sugerir a comunidade ao cadastrar um assistido pela localização da casa.

**Agentes da comunidade:** o botão **Agentes** (na grade, na lista e na edição da comunidade) abre a página dos agentes daquela comunidade: ver quem atende (função, outras comunidades, situação), **vincular** um agente existente, **criar** um agente novo já vinculado, **alterar** o cadastro (e voltar para a comunidade) e **remover** o vínculo (confirmação em dois toques; a conta e o histórico continuam). Não é possível remover a única comunidade de um agente ativo: vincule-o a outra antes ou desative a conta.

**Ordenação em todas as listagens** (Dioceses, Assistidos, Comunidades, Pastorais e Usuários): no modo lista, o título de cada coluna é um botão: clicar ordena e clicar de novo inverte (a seta ↑/↓ mostra a ordem; o leitor de tela é avisado). Texto começa de A–Z; números e datas, do maior/mais recente. Registros sem valor (ex.: "nunca acessou", "sem visita") ficam sempre no fim. Na grade e no celular, o seletor *Ordenar por* faz o mesmo e inclui opções extras (ex.: idade e comunidade em Assistidos; coordenador em Comunidades). Em Comunidades, o título da primeira coluna tem dois botões: *Comunidade* (nome) e *Nome curto*. Cada lista lembra a sua ordem neste aparelho; a opção padrão volta à ordem original (cadastro/implantação; em Assistidos, a prioridade). A Auditoria segue em ordem de data, do mais recente.

**Tela da comunidade em abas**: *Dados e território* (nome, cor, rural e o desenho no mapa), *Coordenação* (coordenador atual e histórico) e *Agentes* (vincular, criar, alterar e remover agentes). Trocar de aba não apaga o que foi digitado nem o desenho; Coordenação e Agentes salvam na hora, e o botão *Salvar comunidade* aparece só na aba de dados. O botão de agentes nos cartões da lista abre direto a aba *Agentes*.

**Coordenadores da comunidade (vários, com histórico)**: na aba *Coordenação* aparecem todos os coordenadores atuais (a comunidade pode ter mais de um ao mesmo tempo), com telefone, desde quando e há quanto tempo. **Adicionar coordenador** inclui mais uma pessoa sem tirar ninguém. Em cada coordenador: **Substituir** (quem estava sai no dia em que o novo assume e vai para o histórico; os demais continuam), **Encerrar** (sai sem substituto) e **Corrigir**. O **Histórico** guarda quem já coordenou, com início, fim e tempo na função; também é possível registrar coordenadores anteriores e apagar um registro feito por engano. A mesma pessoa (mesmo nome, sem diferença de acento ou maiúscula, ou mesma conta) não pode ter dois períodos que se cruzam; pessoas diferentes podem coordenar juntas. A pessoa pode ou não ter conta no sistema. Toda mudança entra na auditoria. A lista de comunidades mostra todos os coordenadores atuais ou “Sem coordenador”; ao cadastrar uma comunidade nova, já dá para informar um coordenador.

Regras no servidor: pelo menos 3 pontos, no máximo 500, dentro do município de Araruna, sem bordas cruzadas e com nome único. Só é possível excluir uma comunidade sem assistidos; agentes que ficarem sem comunidade são avisados. As 5 comunidades de exemplo são criadas apenas na primeira execução: uma comunidade excluída não volta ao reiniciar o servidor.

## Privacidade (LGPD)

- **Consentimento obrigatório no cadastro**: quem autorizou (o próprio assistido ou um responsável, com nome e parentesco), como (aceite verbal, termo em papel ou mensagem), data e a confirmação de que a finalidade foi explicada. O texto da finalidade fica gravado junto.
- **Cadastros antigos** aparecem como **consentimento pendente** (aviso na ficha, na lista e no formulário de visita) até alguém registrar.
- **Revogação**: “Pessoa pediu para sair do acompanhamento” arquiva o cadastro e bloqueia novas visitas. Reativar exige um novo consentimento.
- **Exportar** (JSON) e **Imprimir/PDF** a ficha completa para entregar ao titular (Pároco/admin).
- **Anonimizar** (Pároco/admin, só cadastro arquivado, não tem volta): apaga nome, idade, telefone, endereço, localização, observações, anotações das visitas e nome do responsável, inclusive na trilha de auditoria. Ficam comunidade, condições, datas e tipos de atendimento.
- **Auditoria** (menu Administração → Auditoria): quem **abriu** a ficha, cadastrou, alterou (com os campos), registrou visita, consentimento, revogação, exportação, anonimização e entradas no sistema. Pároco vê a sua paróquia; administrador vê a diocese. Na ficha, “Quem acessou” mostra o histórico daquele assistido.
- **Arquivados**: filtro na página Assistidos (Pároco/admin).
- **Ficha do assistido em tela própria, com abas**: ao clicar num assistido (lista, cartão, mapa ou pendências) abre a ficha em tela cheia, não mais em pop-up. Abas: *Resumo* (números, endereço, telefone, condições, observações e as últimas visitas), *Cadastro e localização* (o formulário de edição com o mapa, para quem atende a comunidade), *Histórico de visitas* (todas as visitas, agrupadas por mês, com o total por tipo de visitante) e *Privacidade (LGPD)* (consentimento, exportar, imprimir, quem acessou, reativar e anonimizar). “Registrar visita” e “Ver no mapa” ficam no topo (no celular, numa barra fixa embaixo). A seta volta para onde estava. O lápis da lista abre a ficha direto na aba de cadastro; ao salvar, a ficha mostra o resumo atualizado.
- **Tela de cadastro**: “Novo assistido” abre uma tela própria (não um pop-up), com os dados à esquerda e o mapa grande à direita; no celular, um abaixo do outro, com a barra Cancelar/Salvar sempre visível. Ao terminar, volta para onde estava: pelo lápis da lista, volta para a lista; pela ficha, a ficha reabre. Depois de um cadastro novo, a ficha abre para conferir. O que foi digitado não se perde se a tela for redesenhada (ex.: sincronização).
- **Editar cadastro**: na ficha ou na lista, **Editar** abre o cadastro preenchido (nome, idade, telefone, endereço, comunidade, condições e observações). **Corrigir a localização no mapa** abre direto no mapa: toque no mapa, arraste o marcador, use o GPS ou a busca pelo endereço; o ponto cinza mostra onde a casa estava e **Posição salva** desfaz. Só os campos alterados são enviados e a auditoria registra quais foram (ex.: “Alterou: endereço, localização”). Sem internet, a alteração entra na fila e é enviada depois. Cadastros arquivados ou anonimizados não são editados.
- **Página Assistidos em grade ou lista**: a chave ao lado de “Novo assistido” alterna entre os cartões e uma tabela compacta (assistido, endereço, situação, última visita e ações). Nos dois modos há o botão de **editar** (lápis) além de registrar visita, como chegar e ligar. A escolha fica salva no aparelho.
- **Termo de consentimento em papel**: no cadastro (e ao registrar depois), **Imprimir termo para assinatura** gera o termo já preenchido com o nome do assistido e do responsável.
- **Retenção automática** (Auditoria → Regras de privacidade, só o administrador altera): fichas arquivadas há mais de N anos (padrão 5; 0 desliga) são anonimizadas sozinhas, uma vez por dia; a auditoria é guardada por N anos (padrão 5). Também limpa sessões vencidas e a fila offline antiga. Botão **Executar agora** e contagem de fichas vencidas.
- **Verificação em duas etapas** (Minha conta): aplicativo autenticador (Google/Microsoft Authenticator, Aegis) por QR code, 8 códigos de recuperação de uso único (copiar/imprimir), gerar novos ou desativar com a senha. No login, depois da senha, pede o código de 6 números. Pároco/admin pode **redefinir** a de outra pessoa (Usuários → editar). A diocese pode tornar **obrigatória para Párocos e administradores**: quem não tiver ativa só consegue ativar ou sair.
- **Modelos de documentos** em `docs/lgpd/`: política de privacidade, acordo de tratamento de dados (DPA) e plano de resposta a incidentes (revisar com advogado).

## Modo offline (PWA)

- **Instalável** no celular (manifest + ícones) e **abre sem internet**: o service worker (`public/sw.js`) guarda a página e as bibliotecas.
- A cada carga, os dados do escopo da pessoa são copiados no aparelho (**IndexedDB**). Sem internet, o app abre com essa cópia (até 30 dias sem sincronizar).
- **Sem sinal**, visitas, cadastros (com consentimento), consentimentos e aberturas de ficha entram numa **fila** com id gerado no aparelho e aparecem na tela como “aguardando envio”. O aviso no topo mostra “Sem internet · N aguardando”.
- Quando a conexão volta, a fila vai para `POST /api/sync`. O mesmo id **nunca grava duas vezes** (reenvio, resposta perdida). O que o servidor recusar (ex.: consentimento revogado no meio-tempo) aparece em vermelho, com o motivo, para a pessoa anotar e descartar.
- Na auditoria, ações feitas sem internet ficam marcadas como **offline**, com a hora em que aconteceram no aparelho.
- **Sair** apaga a cópia local; se houver registros não enviados, o app avisa antes.
- **Mapa offline (automático, por cidade)**: ao cadastrar uma cidade, o servidor baixa sozinho, na Overpass API, as ruas, rios e áreas verdes (dados do OpenStreetMap, ODbL) de ≈ 11 × 12 km em volta do centro, **ampliados para cobrir as matrizes e os territórios das comunidades das paróquias da cidade** (1 km de margem; limite de 0,25 grau²). Ao criar ou mudar o território de uma comunidade, ou mover a matriz, se a área já baixada não cobre mais tudo, o mapa da cidade volta sozinho para a fila (capelas rurais longe do centro também ficam no mapa). Ninguém precisa baixar nada à mão: a antiga aba "Mapa offline" da paróquia foi removida; mapas de paróquia baixados antes continuam indo para os celulares. Os celulares baixam na carga seguinte e guardam no IndexedDB; sem internet (ou se nenhum provedor de imagens responder), o mapa é desenhado a partir dessa cópia. Sair da conta apaga os dados pessoais, mas mantém o mapa. Servidor Overpass: `OVERPASS_URL` (padrão overpass-api.de, com reserva).
- Se a sessão for encerrada pelo servidor (ex.: senha redefinida depois da perda do celular), o app apaga a cópia local assim que tiver internet.
- Precisam de internet: revogar, exportar, anonimizar, páginas de administração. As imagens do mapa não ficam guardadas (a política do OpenStreetMap proíbe baixar para uso offline): por isso o mapa offline usa os traços vetoriais.

## Dados de teste no banco

Para validar o sistema sem cadastrar tudo à mão, injete 15 assistidos fictícios (com cerca de 6 meses de visitas e 2 pedidos de Unção) no banco configurado. Nada do que já existe é apagado, e rodar de novo não duplica:

```bash
npm run seed
```

```bash
npm run seed -- --com-usuarios     # também cria pe.valdecirliss, maria, joao e lucia (senha 1234)
```

```bash
npm run seed -- --remover          # tira os assistidos de teste antes de usar para valer
```

Pode rodar com o servidor ligado; basta recarregar a página. Os assistidos de teste usam os ids `a1`…`a15`, então o `--remover` não mexe em cadastros reais. Contas de usuário criadas pelo `--com-usuarios` não são removidas: desative-as em "Gerenciar usuários".

## Contas e perfis de acesso

| Nível de acesso | Vê | Pode |
|---|---|---|
| **Administrador** | toda a diocese | **configura as paróquias e acompanha o painel analítico** — o menu tem só Painel Analítico, Mapa Territorial (territórios e igrejas, sem assistidos), Paróquias e Auditoria. **Não vê** Pendências da Paróquia, Pastorais, Comunidades, Usuários nem Assistidos, e **não recebe os pedidos de urgência sacramental** (são da paróquia). Como o bispo, recebe na carga inicial os assistidos **sem dados pessoais** (só datas e tipos de visita, para os números), `alerts: []` e o `parishPanel`; o servidor recusa `/assistidos*`, `/alerts*`, `/visits*` e `/sync` com 403 `admin_analytics`. No painel vê a estatística **Sacramentos ministrados pelo clero (90 dias)**: Unções e Confissões por paróquia e por padre (`parishPanel[].sacraments = { uncao, confissao, visitas, byPriest: [{ name, uncao, confissao, visitas }] }`); **só ele cadastra cidades e paróquias**; edita e desativa outros administradores (criar, só o operador da plataforma) |
| **Bispo** (painel da diocese, só leitura) | o painel analítico de todas as paróquias, **sem nomes nem dados pessoais** | nada além de ver o painel; o servidor recusa qualquer outra rota (`bispo_readonly`). O **administrador da diocese** cadastra os bispos (Paróquias › Diocese › Bispos) e, em cada um, cria ou associa o "Acesso ao painel da diocese"; senha provisória e desativação ficam em Usuários. O operador da plataforma só cria administradores |
| **Administração da paróquia** (todo o clero: Pároco, Vigário, Diácono, Seminarista; e Secretário(a)) | toda a paróquia (painel só dela) | configura comunidades, pastorais e serviços, usuários e assistidos; recebe alertas. Criar ou alterar outras contas de administração da paróquia fica com o Pároco (e o administrador da diocese) |
| **Comunidades marcadas** (agentes de pastoral e ministros leigos) | só as comunidades marcadas | cadastrar assistidos e registrar visitas |

Contas antigas de Diácono ou Seminarista que tinham acesso só às comunidades marcadas são migradas automaticamente para a administração da paróquia (a paróquia vem da conta ou das comunidades que atendiam).

**Painel analítico por perfil**

- **Bispo** (painel próprio, sempre começa pela diocese): **1. Visão da diocese** (paróquias, assistidos, cobertura de 30 dias, prioridades, sacramentos aguardando o padre, agentes ativos, visitas por mês com tendência, situação das paróquias e sacramentos administrados); **2. Onde agir** — pontos de atenção de cada paróquia com o **direcionamento sugerido ao pároco** (cobertura baixa, pedidos de Unção/Confissão parados há mais de 7 dias, paróquia sem pároco ou sem agentes, muitos assistidos por agente, comunidades sem agente, queda nas visitas, administração da paróquia sem acessar) e um destaque positivo; **3. Sacramentos ministrados pelo clero (90 dias)** — Unções e Confissões por paróquia e por padre; **4. Todas as paróquias** — tabela com situação (precisa de ação / atenção / em dia), cobertura, prioridades, sacramentos aguardando, agentes e visitas com tendência. Tocar numa paróquia abre o painel dela (sem dados pessoais), com "Voltar à visão da diocese". Os números por paróquia vêm agregados do servidor (`parishPanel` na carga inicial do bispo e do administrador da diocese, que usa o mesmo painel).
- **Administrador**, com "Todas as paróquias" no menu: números da diocese inteira e a tabela **Por paróquia** (comunidades, assistidos, cobertura dos 30 dias, críticos e visitas de cada paróquia). O bispo não vê a lista de prioridades (que traz nomes).
- **Administração da paróquia**: o mesmo painel, só com a sua paróquia.
- **Agente**: **Meu painel**, com só o que é dele: minhas visitas (30 dias), assistidos que acompanho, quem precisa de visita, meus pedidos ao Pároco, minhas visitas por mês, o que fiz (90 dias), próximas visitas e minhas últimas visitas.

**Clero com acesso ao sistema.** Pároco, Vigário, Diácono e Seminarista são cadastrados na paróquia, aba **Clero** (não em Usuários). Ao adicionar, escolha "Criar acesso agora" para gerar usuário e senha provisória: Pároco e Vigário ficam com a administração da paróquia; Diácono e Seminarista atendem todas as comunidades da paróquia (ajustável depois em Usuários). `POST /api/clergy` e `PATCH /api/clergy/:id` aceitam `account: { username, password }` e, nesse caso, respondem `{ clergy, account }`.

**Nova paróquia com a conta de administração.** Ao cadastrar uma paróquia, o administrador pode criar junto a conta de quem vai administrá-la (nome, função Pároco/Vigário/Secretário(a), usuário e senha provisória). O sistema mostra as credenciais uma vez; no primeiro acesso a senha deve ser trocada. `POST /api/parishes` aceita `admin: { name, funcao, username, password }` (opcional).

### Função na paróquia (cadastro de usuário)

O cadastro começa por **quem é a pessoa**. A função escolhida já define o nível de acesso e como as visitas dela são registradas. O nível de acesso é automático (vem da função) e aparece só para conferência na aba Acesso.

| Função | Acesso padrão | Visitas registradas como | Clero da paróquia |
|---|---|---|---|
| Pároco | Gestão da paróquia | Padre (atende Confissão e Unção) | sim, ligado à conta |
| Vigário paroquial | Gestão da paróquia | Padre (atende Confissão e Unção) | sim, ligado à conta |
| Diácono | Comunidades marcadas | Diácono (leva a Sagrada Comunhão) | sim, ligado à conta |
| Seminarista | Comunidades marcadas | Agente (ou Ministro, se participar do serviço dos Ministros) | — |
| Secretário(a) paroquial | Gestão da paróquia | Agente (ou Ministro, se participar do serviço dos Ministros) | — |
| Agente de pastoral | Comunidades marcadas | Agente, ou Ministro se participar do serviço dos Ministros Extraordinários da Sagrada Comunhão | — |
| Administrador(a) | Administração da diocese | Agente | — |

> **Administradores** da diocese não são criados no cadastro de usuários: só o **operador da plataforma** cria essas contas (ao implantar a diocese ou em "Novo administrador" na ficha da diocese). O servidor recusa (403) criar ou promover uma conta a administrador pela diocese.

- No mesmo formulário (em abas: Pessoa, Comunidades, Pastorais e serviços, Acesso): as **pastorais e serviços** em que a pessoa atua (pode ser mais de uma). **Participar do serviço dos Ministros Extraordinários da Sagrada Comunhão é o que faz da pessoa ministro(a)**: as visitas passam a ser registradas como "Ministro da Eucaristia" — vale também quando a pessoa é incluída ou retirada pela tela da pastoral. O serviço é reconhecido pelo nome (contém "Comunhão" ou "Eucaristia").
- A **coordenação** de pastorais e comunidades continua sendo definida na própria pastoral ou na aba Coordenação da comunidade; o cadastro do usuário mostra o que a pessoa coordena.
- **Gênero e data de nascimento** (aba Pessoa): obrigatórios ao criar; data digitada como dd/mm/aaaa, com a idade calculada ao lado. Pároco, Vigário, Diácono e Seminarista ficam com gênero masculino. Contas antigas podem ser salvas sem esses dados. API: `gender` (`M`/`F`) e `birthDate` (AAAA-MM-DD).
- **Endereço** (aba própria): logradouro, número, bairro e CEP obrigatórios ao criar; complemento e ponto de referência opcionais. Telefone/WhatsApp e e-mail (opcionais) ficam na aba Pessoa. **Cidade e estado vêm da paróquia** da pessoa (a da conta de gestão ou a da comunidade marcada) e não são digitados. Contas criadas antes podem ser salvas sem endereço; se começar a preencher, completa o obrigatório. API: `addrStreet`, `addrNumber`, `addrDistrict`, `addrComplement`, `addrZip`, `addrReference`, `phone`, `email`; a resposta traz `address` com `city` e `uf`.
- Assistidos não são usuários: são as pessoas visitadas (idosos, acamados, pessoas em pós-operatório, crianças da Pastoral da Criança…).
- Contas antigas recebem a função provável pelo perfil e pelo texto livre que existia antes (ex.: "Vigário" → Vigário paroquial).
- API: `POST/PATCH /api/users` aceitam `funcao` e `ministries` (ids das pastorais); `role` sai da função quando não informado e `visitorType` sai da função e da participação no serviço dos Ministros.

- **Entrar:** usuário (sem diferenciar maiúsculas) + senha; opção de lembrar o usuário no aparelho; aviso de Caps Lock; botão para mostrar a senha.
- **Sair:** botão "Sair" no cabeçalho (computador) ou em "Minha conta" (celular). Encerra a sessão no servidor.
- **Trocar senha:** "Minha conta → Trocar minha senha". Encerra as outras sessões abertas da conta.
- **Gerenciar usuários** (Pároco e administrador): criar conta com senha provisória, editar dados, perfil e comunidades, redefinir senha e desativar. Senha redefinida também é provisória e derruba as sessões da pessoa.
- Proteções: 5 senhas erradas bloqueiam o login por 5 min (e 30 erros do mesmo IP, em qualquer conta, bloqueiam o IP por 15 min); ninguém desativa nem rebaixa a própria conta; o sistema sempre mantém pelo menos um administrador ativo.
- Bancos criados pela versão anterior (login por PIN) são migrados automaticamente: `u1…u4` viram `pe.valdecirliss`, `maria`, `joao`, `lucia`, com as mesmas senhas.

```bash
npm test
```

Configuração em `.env` (veja `.env.example`).

## Regras de negócio (no servidor)

| Regra | Onde |
|---|---|
| Agente só vê/edita assistidos das **próprias comunidades**; Pároco vê todas | todas as rotas |
| Visita exige ≥ 1 atendimento (`escuta`, `comunhao`, `uncao`); data válida e **não futura** (fuso da paróquia) | `POST /assistidos/:id/visits` |
| `uncao` registrada por agente/ministro → **cria alerta** para o Pároco | idem |
| `uncao` (Unção dos Enfermos) e/ou `confissao` (Confissão) com visitante `paroco` → **encerra** os alertas em aberto do assistido; os dois podem ir na mesma visita. `confissao` só é aceita do padre (outros: 403) — quem não é padre faz o pedido com `uncao` | idem |
| Autor da visita calculado no servidor (ex.: "Ministro da Eucaristia (reg. por Maria)") | idem |
| Cadastro sem coordenadas → centro da comunidade | `POST /assistidos` |
| Condições só da lista oficial; idade 0–120 | validação |
| Arquivar/reativar cadastro e gerir usuários: **Pároco ou administrador** | — |
| Excluir visita: autor, Pároco ou administrador; alerta pendente gerado por ela é removido junto | `DELETE /visits/:id` |

Semáforo: **verde** até 20 dias, **amarelo** 21–29, **vermelho** 30+ ou sem visita.

## API

Autenticação: `Authorization: Bearer <token>` (token de `POST /api/auth/login`). Erros vêm como `{ "error": "mensagem", "field"?: "campo" }`.

| Método | Rota | Descrição |
|---|---|---|
| GET | `/api/health` | Status, data de hoje, modo demo |
| POST | `/api/auth/login` | `{ username, password }` → `{ token, user }` (`user.mustChangePassword` indica senha provisória) |
| POST | `/api/auth/logout` | Encerra a sessão |
| PUT | `/api/auth/password` | `{ currentPassword, newPassword }` → usuário atualizado |
| GET | `/api/auth/demo-accounts` | Contas de exemplo para a tela de login (vazio fora do modo demo) |
| POST | `/api/auth/demo-login` | `{ userId }` — troca rápida de perfil, só com `DEMO_MODE=1` e já logado |
| GET | `/api/me` | Usuário logado |
| GET | `/api/bootstrap` | Tudo que a tela precisa: usuário, comunidades, assistidos (com visitas) e alertas do escopo |
| GET | `/api/ministries` | Pastorais, serviços e movimentos com membros |
| POST | `/api/ministries` | `{ name, kind: pastoral\|servico\|movimento, audience?, description?, hex?, coordinatorId? }` (Pároco/admin) |
| PATCH | `/api/ministries/:id` | Alterar; `{ active: false }` desativa (Pároco/admin) |
| DELETE | `/api/ministries/:id` | Excluir (os membros saem da lista; as contas continuam) |
| POST | `/api/ministries/:id/members` | `{ userId }` inclui um membro (Pároco/admin) |
| DELETE | `/api/ministries/:id/members/:userId` | Remove um membro; recusado para quem coordena (Pároco/admin) |
| GET | `/api/structure` | Diocese → cidades → paróquias (com números de comunidades, assistidos e pároco) |
| PUT | `/api/diocese` | `{ name, bishop, address, phone, email }` (admin) |
| POST · PATCH · DELETE | `/api/cities[/:id]` | `{ name, uf }`; excluir só cidade sem paróquias (admin) |
| GET | `/api/parishes/:id` | Paróquia com clero ativo |
| POST | `/api/parishes` | `{ cityId, name, patron?, address?, phone?, email?, matriz: { lat, lng } }` (admin) |
| PATCH | `/api/parishes/:id` | Alterar (admin ou o Pároco da paróquia; cidade só o admin) |
| DELETE | `/api/parishes/:id` | Excluir paróquia sem comunidades (admin) |
| GET | `/api/clergy?parishId=` | Clero da paróquia, inclusive períodos encerrados (admin ou o Pároco dela) |
| POST | `/api/clergy` | `{ parishId, role: paroco\|vigario\|diacono\|seminarista, name, phone?, email?, since?, ordainedAt?, notes?, userId?, account? }` — um pároco ativo por paróquia; `ordainedAt` = data de ordenação (sacerdotal para pároco/vigário, diaconal para diácono; ignorada para seminarista) |
| PATCH | `/api/clergy/:id` | Alterar; `{ active: false }` encerra o período (Pároco/admin) |
| DELETE | `/api/clergy/:id` | Remover o registro (Pároco/admin) |
| GET | `/api/communities` | Comunidades com território, área (km²) e números de assistidos e agentes |
| POST | `/api/communities` | `{ name, short?, hex, rural, path: [[lat,lng],…] }` (Pároco/admin) |
| PATCH | `/api/communities/:id` | Editar dados ou território (Pároco/admin) |
| DELETE | `/api/communities/:id` | Excluir comunidade sem assistidos (Pároco/admin) |
| GET | `/api/communities/:id/agents` | Agentes vinculados à comunidade, inclusive desativados (Pároco/admin) |
| POST | `/api/communities/:id/agents` | `{ userId }` vincula um agente ativo (Pároco/admin) |
| DELETE | `/api/communities/:id/agents/:userId` | Desvincula; recusado se for a única comunidade de um agente ativo (Pároco/admin) |
| GET | `/api/assistidos?community=&status=&q=` | Lista filtrada (status: `verde`/`amarelo`/`vermelho`) |
| GET | `/api/assistidos/:id?view=1` | Ficha com histórico (`view=1` registra a abertura na auditoria) |
| POST | `/api/assistidos` | Novo cadastro; exige `consent: { grantedBy: titular\|responsavel, responsibleName?, relationship?, method: verbal\|papel\|mensagem, date?, accepted: true }`. `id` opcional gerado no aparelho (`a_…`) |
| GET | `/api/assistidos/:id/consents` | Histórico de consentimentos |
| POST | `/api/assistidos/:id/consent` | Registrar consentimento (mesmos campos; `id` opcional `cs_…`) |
| POST | `/api/assistidos/:id/consent/revoke` | `{ reason? }` revoga e arquiva |
| GET | `/api/assistidos/:id/export` | Ficha completa em JSON para o titular (Pároco/admin) |
| POST | `/api/assistidos/:id/anonymize` | `{ confirm: true }` anonimiza, sem volta (Pároco/admin) |
| POST | `/api/sync` | `{ ops: [{ opId, type: assistido.create\|visit.create\|consent.create\|view, at, payload }] }` → resultado por operação; o mesmo `opId` não grava duas vezes |
| GET | `/api/cities/:id/map` | Mapa da cidade (traços e nomes do OpenStreetMap) |
| POST | `/api/cities/:id/map` | Baixar de novo o mapa da cidade (admin) |
| GET | `/api/geo/municipios?uf=PR` | Nomes oficiais dos municípios da UF (para sugestões) |
| GET | `/api/platform/dioceses` | Dioceses com números de uso e administradores (só operador) |
| POST | `/api/platform/dioceses` | `{ name, bishop?, address?, phone?, email?, admin: { name, username, password }, cities?: [{ name, uf }] }` implanta a diocese (só operador) |
| GET · PATCH | `/api/platform/dioceses/:id` | Detalhe · alterar dados e `status: ativa\|suspensa\|encerrada` (`reason?`) (só operador) |
| POST | `/api/platform/dioceses/:id/admins` | `{ name, username, password }` novo administrador (só operador) |
| PATCH | `/api/platform/dioceses/:id/admins/:userId` | `{ password }` senha provisória · `{ active }` · `{ resetMfa: true }` (só operador) |
| GET | `/api/audit?action=&userId=&entityId=&from=&to=&q=&limit=&offset=` | Trilha de auditoria (Pároco: a sua paróquia; admin: tudo) |
| GET | `/api/privacy` | Regras de privacidade + fichas vencidas, última execução (Pároco/admin) |
| PUT | `/api/privacy` | `{ retentionYears: 0-50, auditYears: 1-50, requireMfa }` (admin; exigir 2 etapas pede a do próprio admin ativa) |
| POST | `/api/privacy/retention/run` | Executa a retenção agora (admin) |
| POST | `/api/auth/login` | Com duas etapas ativa: `{ mfaRequired: true, challenge }` em vez do token |
| POST | `/api/auth/mfa/verify` | `{ challenge, code }` (código do app ou de recuperação) → `{ token, user, recoveryLeft }` |
| POST | `/api/auth/mfa/setup` · `/enable` | Gera a chave/QR · confirma com o 1º código `{ code }` → `{ recoveryCodes }` |
| POST | `/api/auth/mfa/disable` · `/recovery` | `{ password }` desativa · gera novos códigos |
| PATCH | `/api/users/:id` | `{ resetMfa: true }` desliga as duas etapas da pessoa (Pároco/admin) |
| GET | `/api/parishes/:id/basemap` | Mapa offline da paróquia (traços OSM) |
| POST | `/api/parishes/:id/basemap` | Baixa/atualiza o mapa offline da paróquia pela Overpass API (legado; a tela usa o mapa automático da cidade) |
| PATCH | `/api/assistidos/:id` | Editar (Pároco também pode `{ active }`) |
| DELETE | `/api/assistidos/:id` | Arquivar (Pároco; histórico preservado) |
| POST | `/api/assistidos/:id/visits` | `{ date?, visitorType?, services[], note?, agentId? }` → `{ assistido, alerts, outcome, status }`. `agentId` = agente que fez a visita; precisa atender a comunidade do assistido (ignorado quando o visitante é o Pároco) |
| DELETE | `/api/visits/:id` | Remover lançamento errado |
| GET | `/api/alerts?status=open` | Pedidos sacramentais |
| POST | `/api/alerts/:id/resolve` | Encerrar manualmente (Pároco/admin) |
| GET | `/api/stats` | Totais por status/comunidade, visitas dos últimos 6 meses, atendimentos |
| GET/POST | `/api/users` | Listar/criar usuários `{ username, name, password, role, title, visitorType, communities[] }` (Pároco/admin) |
| PATCH | `/api/users/:id` | Editar, redefinir senha, comunidades, `{ active }` (Pároco/admin; contas de admin só por admin) |
| POST | `/api/admin/reset-demo` | Restaurar dados fictícios (só modo demo) |

Exemplo:

```bash
curl -X POST localhost:3000/api/auth/login -H 'content-type: application/json' -d '{"username":"admin.cm","password":"12345"}'
```

## O que mudou no frontend (`public/index.html`)

- Módulos `Seed` e o `Store` com `localStorage` saíram; entrou `Api` (fetch com token) e um `Store` alimentado por `/api/bootstrap`.
- Tela de **login** (usuário + senha), menu **Minha conta** (trocar senha, gerenciar usuários, sair) e aviso de senha provisória.
- Em modo demo, um seletor no cabeçalho troca de perfil sem senha.
- Registrar visita e cadastrar assistido chamam a API; botão fica desabilitado enquanto salva e erros do servidor aparecem no aviso.
- Configurações do mapa (OSM/Google) continuam no `localStorage` do aparelho.

## Estrutura

```
src/server.js   inicialização (.env, porta, banco)
src/app.js      rotas e regras de permissão
src/domain.js   regras puras: datas, semáforo, validação, autor da visita
src/repo.js     SQL ↔ objetos no formato do frontend
src/db.js       esquema SQLite
src/auth.js     senhas (scrypt), sessões, perfis, limitador de tentativas
src/totp.js     verificação em duas etapas (TOTP RFC 6238, códigos de recuperação)
src/basemap.js  mapa offline: consulta Overpass e formato compacto dos traços
src/municipios.js + src/data/municipios.json   municípios do IBGE (nome oficial e coordenadas)
src/seed.js     comunidades, usuários e dados de demonstração
test/           testes da API (node:test); isolamento.test.js = separação entre dioceses; plataforma.test.js = operador
public/sw.js    service worker (abre sem internet)
public/manifest.webmanifest, public/icons/   app instalável
```

## Paleta dos gráficos

Os gráficos usam **3 cores principais** (`Config.CHART` em `public/index.html`), validadas para daltonismo (protanopia/deuteranopia) e contraste sobre fundo branco; a cor da página não muda:

| Cor | Hex | Uso |
|---|---|---|
| Azul | `#1f4fb4` (tom claro `#93b4fb`) | agentes da pastoral, séries únicas (visitas por mês: mês atual cheio, anteriores no tom claro) e barras de cobertura |
| Ouro | `#a8841c` | ministros da Sagrada Comunhão |
| Violeta | `#7c3aed` (tom claro `#a78bfa`) | clero: Padre; o Diácono usa o tom claro da mesma família |

Gráficos de **situação** (em dia / atenção / prioridade; precisa de ação) continuam com as cores de status da página (verde, âmbar, vermelho), que têm significado próprio em todo o sistema.

## Verificação automática de layout

O app ocupa a tela inteira: só a área de conteúdo e as janelas rolam. Um elemento posicionado (por exemplo um texto `.sr-only` de tabela, um menu ou um marcador) que fique fora de um contêiner com `position: relative` estica a página e deixa uma **área vazia embaixo** ou rolagem lateral. Há três camadas contra isso:

1. **Estilo** (`styles/app.css`): a área de conteúdo (`#main`) e todo contêiner com rolagem prendem os elementos posicionados.
2. **Proteção no próprio app** (`LayoutGuard` em `public/index.html`): sempre que a tela muda, confere se a página vazou; se vazou, prende o elemento ao contêiner com rolagem mais próximo, volta a página ao topo, avisa no console e registra o caso em `window.__layoutFixes`.
3. **Verificador** (`npm run check:layout`, script `scripts/check-layout.mjs`): sobe um servidor de demonstração com duas paróquias e um bispo, entra como administrador, pároco, agente, bispo e operador, no computador (1366×768) e no celular (390×844), abre cada tela e **cada aba**, rola até o fim e **falha** se a página ficar maior que a janela, se a proteção do app precisou corrigir algo (o bug existe e deve ser corrigido na origem) ou se houver erro de JavaScript. Mostra a tela, a aba e o elemento culpado.

**Campos alinhados.** Em cada tela, aba e na janela de **Registrar visita**, o verificador também confere os campos que ficam lado a lado na mesma linha: todos precisam ter o mesmo topo e a mesma altura (ex.: Data × Quem visitou). No estilo (`styles/app.css`), todo campo padrão tem a mesma altura (data, seleção, campo travado) e um selo no rótulo (como o número da etapa) não deixa o rótulo mais alto que o do vizinho; no celular, campos que não cabem lado a lado devem ser empilhados.

`npm run verify` roda os testes da API e a verificação de layout; `npm run build:preview` roda a verificação antes de gerar a prévia (se o Playwright não estiver instalado, só avisa). Requer `npm i -D playwright && npx playwright install chromium`. Para depurar um perfil: `LAYOUT_ONLY=padre LAYOUT_DEBUG=1 npm run check:layout`.

## Segurança

Correções feitas a partir da auditoria de segurança (todas com teste em `test/seguranca.test.js`):

| # | O quê | Como ficou |
|---|---|---|
| 1 | Senha padrão e troca obrigatória | Sem senha padrão fora da demonstração (sorteada); com senha provisória o servidor só aceita trocar a senha e sair; a carga inicial vem vazia |
| 2 | "Quem visitou" | Automático pela função: padres → Padre; diácono → Diácono; leigo ministro(a) escolhe Ministro ou Agente; demais → Agente. Cada pessoa registra a visita no próprio nome; ninguém registra em nome de outro agente (o administrador da diocese não acessa os assistidos). **Sagrada Comunhão** só por ministros e clero (padre, vigário, diácono, seminarista) |
| 3 | Contas de gestão | Só o administrador ou o Pároco criam/alteram contas de gestão (secretária e vigário gerenciam apenas agentes) |
| 4 | Modo demonstração | "Restaurar" só para administrador; recusado em `NODE_ENV=production`; aviso no terminal |
| 5 | Navegador | CSP (scripts só do próprio sistema + hash do script da página), HSTS sob HTTPS, `Permissions-Policy`; bibliotecas locais, sem CDN; Express atualizado (falhas conhecidas em body-parser/qs/path-to-regexp) |
| 6 | Tentativas de login | Por usuário+IP (5 erros → 5 min) e por IP (30 erros em 15 min → 15 min); memória limitada |
| 7 | Senhas | Mínimo 8; recusa sequências, repetições, senhas comuns e o próprio login |
| 8 | Enumeração | Mesmo tempo de resposta com ou sem usuário; o aviso do login antigo não revela o login novo |
| 9 | Sessões e backup | Gestão: sessão de 7 dias e saída após 24 h sem uso (`SESSION_DAYS_GESTAO`, `IDLE_HOURS_GESTAO`); agentes: 30 dias. Backup da prévia cifrado com senha (AES-GCM 256, PBKDF2 250 mil iterações) |
| 10 | Datas | Visita no máximo 1 ano antes do cadastro do assistido; horário vindo do modo offline vale até 30 dias para trás |
| 11 | Autor da visita | Cada um registra em nome próprio; só o administrador indica outro agente |

Em produção: sirva por **HTTPS** (proxy reverso) com `TRUST_PROXY=1`, para o HSTS e o limitador verem o IP real.

## Implantação

Qualquer VPS com Node 22: `npm ci --omit=dev && npm start` atrás de um proxy HTTPS (Caddy/nginx, com `TRUST_PROXY=1`). **HTTPS é obrigatório** para o GPS do celular, a instalação do app e o modo offline funcionarem (o service worker só roda em HTTPS ou em `localhost`). Backup = copiar `data/pastoral.db` (ou `sqlite3 pastoral.db ".backup bkp.db"`).

## Prévia publicada (claude.ai)

```bash
npm run build:preview
```

Gera `preview/dist/pastoral-saude-preview.html`: o frontend com o backend real rodando no navegador (SQLite em WebAssembly), para publicar como Artifact. Na prévia não há instalação nem service worker (ela roda dentro de outra página); o resto, inclusive LGPD e auditoria, funciona.

**Os dados da prévia ficam só no navegador** de cada computador (não há servidor). Para continuar em outro computador, use o painel *Dados desta prévia* (no topo de *Minha conta*, depois de entrar): **Exportar dados** pede uma senha para o arquivo e baixa um arquivo `pastorale-previa-AAAA-MM-DD.json` com **todos os dados**: o banco inteiro (todas as tabelas: dioceses, bispos, cidades, paróquias, clero, comunidades e territórios, coordenadores, pastorais, usuários e senhas, assistidos, visitas, pedidos ao Pároco, consentimentos, auditoria, mapas e configurações) e as preferências do aparelho (mapa, grade/lista, menu); registros feitos sem internet que estejam na fila entram no banco antes. O painel mostra a contagem de cada tabela; no outro computador, **Importar arquivo…** mostra o resumo do arquivo (assistidos, visitas, comunidades, usuários) e pede confirmação antes de trocar os dados. Antes de trocar, o sistema guarda uma cópia dos dados que estavam ali (*Restaurar dados anteriores* desfaz a importação). Depois de importar, entre com os usuários e senhas do computador de origem. Publicar uma versão nova da prévia no mesmo link não apaga os dados já salvos nos navegadores.

Páginas publicadas no claude.ai não podem carregar imagens de servidores de mapa. Por isso, na prévia o fundo do mapa é **desenhado na própria página** a partir dos dados do OpenStreetMap de Araruna (ruas, rodovias, rios, áreas verdes; nomes das ruas a partir do zoom 16), com crédito aos colaboradores do OpenStreetMap (licença ODbL). Os dados vêm de uma única consulta à API do OpenStreetMap:

```bash
npm run preview:osm
```

O resultado fica em `preview/osm-cache/` (fora do zip e do git) e é reaproveitado nos builds seguintes. No servidor de verdade (`npm start`) nada disso é usado: o mapa carrega as imagens normais do OpenStreetMap, CARTO ou Esri.
