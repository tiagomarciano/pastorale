# Publicar o Pastorale na Vercel com o banco no Supabase

O servidor é o mesmo do computador do trabalho. Na Vercel ele roda como função (sem disco permanente), então os
dados ficam no **Postgres do Supabase**. Fora da Vercel, sem `DATABASE_URL`, ele continua usando o arquivo SQLite.

## 1. Supabase: projeto e endereço do banco

1. Em [supabase.com](https://supabase.com), crie um projeto (ou use o seu) na região **South America (São Paulo)**.
2. Clique em **Connect** › **Connection string** › **Transaction pooler** e copie o endereço
   (`postgresql://postgres.xxxx:[SENHA]@aws-0-sa-east-1.pooler.supabase.com:6543/postgres`), trocando `[SENHA]` pela senha do banco.
3. Em **Project Settings › Database › SSL Configuration**, clique em **Download certificate**. Guarde o arquivo `.crt`.

As tabelas são criadas sozinhas na primeira vez que o servidor (ou o script de cópia) se conecta.

## 2. Copiar os dados do computador do trabalho (uma vez)

No computador onde o sistema roda hoje, **pare o servidor** e, na pasta do projeto atualizada (`git pull` e `npm install`):

Linux / macOS:
```bash
DATABASE_URL="postgresql://…(endereço do passo 1)…" PG_SSL_CA="$(cat caminho/do/certificado.crt)" npm run migrar:supabase
```

Windows (PowerShell):
```powershell
$env:DATABASE_URL="postgresql://…"; $env:PG_SSL_CA=(Get-Content caminho\do\certificado.crt -Raw); npm run migrar:supabase
```

- O script lê `data/pastoral.db` (ou o caminho que você passar) **numa cópia**: o arquivo original não muda e serve de backup.
- Tudo vai numa transação só: se algo falhar, nada fica gravado no Supabase.
- No fim ele mostra a quantidade de linhas de cada tabela nos dois bancos.
- Se o servidor da Vercel já tiver sido aberto antes, ele terá criado a estrutura inicial; o script avisa e pede `--substituir`
  (`npm run migrar:supabase -- --substituir`). Se já houver assistidos ou visitas no Supabase, ele nunca substitui.

Depois da cópia, use **só** a versão da Vercel: dois servidores gravando em bancos diferentes separam os dados.

## 3. Vercel: importar o repositório do GitHub

1. Em [vercel.com/new](https://vercel.com/new), importe **tiagomarciano/pastorale**.
2. **Framework Preset:** Other. Não mude Build/Output: o `vercel.json` do projeto já configura tudo.
3. Em **Environment Variables**, cadastre (Production e Preview):

| Variável | Valor |
|---|---|
| `DATABASE_URL` | o endereço do passo 1 (Transaction pooler) |
| `PG_SSL_CA` | o conteúdo do arquivo `.crt` baixado no passo 1 (cole o texto inteiro) |
| `CRON_SECRET` | um texto longo e aleatório (a Vercel usa para chamar a rotina diária de retenção da LGPD) |
| `TZ_PAROQUIA` | `America/Sao_Paulo` |
| `ADMIN_PASSWORD` / `PLATFORM_PASSWORD` | só se for um banco **novo** (sem a cópia do passo 2): senhas iniciais fortes; a troca é obrigatória no 1º acesso |

4. Clique em **Deploy**. Ao terminar, abra o endereço `https://….vercel.app/api/health`: deve mostrar `{"ok":true,…}`.
5. Entre com a sua conta de sempre (os usuários e senhas vieram com a cópia).

Daqui em diante, **cada envio ao GitHub (branch `main`) publica uma nova versão sozinho**.
Se preferir a integração **Supabase › Vercel** (Marketplace), ela cria `POSTGRES_URL` automaticamente; o servidor também aceita essa variável.

## Como funciona na Vercel

- **Função única** (`api/index.js`): páginas e `/api` passam pelo mesmo servidor Express, com os mesmos cabeçalhos de segurança.
- **Região `gru1` (São Paulo)**, perto do Supabase em São Paulo (cada consulta atravessa a rede; regiões distantes deixam o sistema lento).
- **Conexão com o banco** sempre criptografada, conferindo o certificado do Supabase (`PG_SSL_CA`).
- **Retenção (LGPD):** a Vercel chama `/api/cron/retencao` uma vez por dia (`vercel.json › crons`), com a chave `CRON_SECRET`.
- **Mapa de cada cidade:** o download automático (que leva minutos) fica desligado na Vercel; o mapa usa as camadas online.
  Para ligar, defina `CITY_MAPS=1` (pode não terminar dentro do tempo da função).
- **Modo demonstração** é recusado no ambiente de produção da Vercel.

## Desenvolvimento e testes

- Sem `DATABASE_URL`, `npm start` usa o SQLite (`data/pastoral.db`), como antes.
- `npm test` roda os testes no SQLite. Para rodar os mesmos testes no Postgres, aponte para um Postgres de teste
  (cada teste cria um banco novo): `PG_TEST_URL="postgresql://usuario@localhost:5432/postgres" npm run test:pg`.
- O esquema do Postgres está em `src/schema.pg.sql`. Um teste confere que ele tem as mesmas tabelas e colunas do SQLite:
  ao mudar o esquema SQLite (`src/db.js`), atualize os dois.
