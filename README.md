# PixPro API

Backend for the PixPro platform. REST API built with NestJS, TypeScript, Mongoose (MongoDB), Redis and Kafka.

## Prerequisites

| Ferramenta | Versão | Installation                       |
| ---------- | ------ | ---------------------------------- |
| Node.js    | 20.19+ | [nodejs.org](https://nodejs.org)   |
| npm        | 10.x+  | Included with Node.js              |
| Docker     | 24.x+  | [docker.com](https://docker.com)   |
| Git        | 2.x+   | [git-scm.com](https://git-scm.com) |

## Scripts

| Comando                | Description                                      |
| ---------------------- | ------------------------------------------------ |
| `npm install`          | Installs dependencies and sets up Husky hooks    |
| `npm run start:dev`    | Starts the development server with hot reload    |
| `npm run build`        | Builds the project to JavaScript in `dist/`      |
| `npm run start:prod`   | Starts the application from the production build |
| `npm run test`         | Runs unit and integration tests                  |
| `npm run test:cov`     | Runs tests with coverage                         |
| `npm run test:e2e`     | Runs end-to-end tests                            |
| `npm run lint`         | Runs ESLint                                      |
| `npm run lint:fix`     | Runs ESLint with automatic fixes                 |
| `npm run format`       | Formats code with Prettier                       |
| `npm run format:check` | Checks code formatting with Prettier             |
| `npm run typecheck`    | Checks TypeScript types                          |

## Bot de GIFs em merge requests

O job `notify:mr-cat-gif` publica ou atualiza um comentário com um GIF de gato em cada merge request. Configure a variável de CI/CD `GITLAB_BOT_TOKEN`, mascarada, com escopo `api` e acesso de Developer ou superior. Sem a variável, o job apenas ignora o comentário. Use `CAT_GIF_URL` para trocar a fonte padrão (`https://cataas.com/cat/gif`).

## Environment Variables

Copy `.env.example` to `.env` and adjust as needed:

```bash
cp .env.example .env
```

`ADMIN_EMAIL` e `ADMIN_PASSWORD` habilitam a criação do primeiro administrador
ao iniciar a API. Defina as duas variáveis juntas. A senha deve ter pelo menos
8 caracteres e no máximo 72 bytes em UTF-8. O seed usa o mesmo hash bcrypt do
cadastro. Em reinicializações com o mesmo e-mail, a conta e a senha existentes
são preservadas. Se o e-mail pertencer a uma conta sem o papel `ADMIN`, a
inicialização falha. Depois de criar a conta, as duas variáveis podem ser removidas.

## Integração com o Web

A URL base local da API é `https://localhost:3000/api`. Como o certificado
local é autoassinado, clientes de desenvolvimento devem confiar nele ou
desativar a verificação TLS apenas durante testes locais. Se o servidor de
desenvolvimento do Web encaminhar `/api` para a API, o cliente pode usar
`/api` como base relativa. Para chamadas diretas do navegador, configure
`CORS_ORIGIN` com a origem do Web, por padrão `http://localhost:4200`.
O navegador pode ler os cabeçalhos `X-Request-Id` e `Retry-After` quando
presentes. Respostas de erro incluem `statusCode`, `message`, `errors`,
`timestamp`, `path` e `requestId`.

| POST sob `/api/auth` | Corpo JSON                  | Resposta de sucesso                             |
| -------------------- | --------------------------- | ----------------------------------------------- |
| `/register`          | `{ name, email, password }` | `201` com o perfil e `roles`                    |
| `/login`             | `{ email, password }`       | `200` com `{ accessToken, refreshToken, user }` |
| `/refresh`           | `{ refreshToken }`          | `200` com um novo par de tokens                 |
| `/logout`            | Sem corpo, com Bearer JWT   | `204` e revogação do refresh token              |
| `/forgot-password`   | `{ email }`                 | `202` sem corpo                                 |
| `/reset-password`    | `{ token, newPassword }`    | `204` sem corpo                                 |

O perfil tem `id`, `name`, `email` e `roles`. Os papéis são `USER` e
`ADMIN`. O cadastro retorna apenas o perfil. Para abrir uma sessão após
o cadastro, chame o login. A cada refresh, substitua os dois tokens pelo
novo par, pois o refresh anterior é consumido.

Para testar recuperação local, configure `LOCAL_PASSWORD_RESET_INBOX=.local-mail`
no `.env` e rode a API com `NODE_ENV=development`. Cada solicitação para
uma conta existente grava um arquivo nessa pasta com um link
`/reset-password?token=…` na origem de `CORS_ORIGIN`. O link vale por 30
minutos e o token pode ser usado uma vez. A pasta fica fora do Git e do
contexto de build do Docker. Apague os arquivos depois dos testes, pois
contêm links de recuperação. Essa caixa de entrada local não envia e-mails.

## Acesso a usuários

O cadastro público é feito por `POST /api/auth/register` e atribui o papel
`USER`, sem aceitar papéis enviados pelo cliente. Envie o access token retornado por `POST /api/auth/login` no cabeçalho
`Authorization: Bearer <token>` para acessar `/api/users`.

| Operação                                                     | Permissão                               |
| ------------------------------------------------------------ | --------------------------------------- |
| `POST /api/users`, `GET /api/users`, `DELETE /api/users/:id` | `ADMIN` (POST provisiona apenas `USER`) |
| `GET /api/users/:id`, `PATCH /api/users/:id`                 | `ADMIN` ou `USER` da própria conta      |

Token ausente ou inválido retorna `401`. Token válido sem permissão retorna `403`.
O papel `ADMIN` é provisionado apenas pelo seed de inicialização configurado
com `ADMIN_EMAIL` e `ADMIN_PASSWORD`; cadastro e edição de perfil não aceitam
alteração de papéis.

## Local Infrastructure

Para subir as dependências locais e rodar a API em modo de desenvolvimento:

```bash
docker compose up -d mongodb mongodb-read redis kafka kafka-ui inference
npm run start:dev
```

Para conferir os serviços do Compose:

```bash
docker compose ps
```

O Compose expõe o MongoDB de escrita em `localhost:27019`, o MongoDB de leitura
em `localhost:27020`, o Redis em `localhost:6379`, o Kafka em `localhost:9094`
e a interface do Kafka em `http://localhost:8081`.

A inferência local usa `127.0.0.1:8090`. Para configurar o catálogo e testar a
detecção e a remoção de fundo em CPU, consulte o [catálogo de modelos de IA](docs/images.md#catálogo-de-modelos-de-ia).

Para rodar os testes de integração com o Compose, aponte `MONGODB_URI` e
`MONGODB_READ_URI` para bancos de teste nessas portas. Para incluir também
as suítes CQRS e de health com Kafka, use bancos com nomes terminados em
`_cqrs_test` e defina `CQRS_INTEGRATION=true` e `HEALTH_INTEGRATION=true`.

## Docker

Para rodar Web, API, inferência, bancos, Redis e Kafka na mesma stack local,
prepare os certificados em `certs/` e execute `docker compose up -d --build`
no diretório `api`, ao lado do repositório `web`. Acesse
`http://localhost:4200`. A API usa o serviço `inference` da mesma rede Docker.

Após atualizar a branch, rode `docker compose up -d --build --wait` para
reconstruir as imagens e aguardar os serviços. No primeiro build, o Docker baixa
os pesos públicos dos modelos. A inferência roda em CPU, sem chave de API.

Na tela **Enviar imagens**, selecione **Detectar objetos**, **Remover fundo**
ou **Aumentar resolução** e confira o modelo em **Automático**. Para testar a
ampliação, use uma foto de até 2,1 megapixels e confira se o WebP final tem o
dobro da largura e da altura, com nitidez reforçada. Em `GET /api/batches/:id`,
confira o status `COMPLETED` e o `modelId`.

Build the Docker image:

```bash
docker build -t pixpro-api .
```

Run the container:

```bash
docker run --rm --user "$(id -u):$(id -g)" -p 3000:3000 \
  --env-file .env \
  -e TLS_CERT_PATH=/run/certs/cert.pem \
  -e TLS_KEY_PATH=/run/certs/key.pem \
  -v "$(pwd)/certs:/run/certs:ro" \
  pixpro-api
```

Para iniciar a API pelo Compose com acesso à chave TLS local sem executar o
container como root, informe o UID/GID do usuário que possui os arquivos em
`certs/`: `HOST_UID=$(id -u) HOST_GID=$(id -g) docker compose up api`.

## Observabilidade local com Prometheus e Logstash

Use `/health/ready` para verificar o estado atual das dependências. Para
acompanhar métricas ao longo do tempo e investigar eventos, suba Prometheus e
Logstash pelo [Compose de observabilidade](observability/compose.yml). Os
coletores rodam em contêineres próprios e podem continuar ativos enquanto você
reinicia a API.

### 1. Prepare a API

O roteiro usa PowerShell 7, Docker Desktop e a API executada no host, na porta
HTTPS `3000`. Execute os comandos na raiz do repositório `api`. Instale as
dependências com `npm ci` e, se ainda precisar criar o `.env`, use
`.env.example` como ponto de partida. Confira os caminhos do certificado e da
chave TLS e configure um ADMIN local pelo seed, conforme
[Acesso a usuários](#acesso-a-usuários). Se a conta já existir, use a senha
atual dela.

No primeiro terminal, suba as dependências, prepare o destino dos logs e
inicie a API:

```powershell
docker compose up -d --wait mongodb mongodb-read redis kafka
New-Item -ItemType Directory -Force observability/local | Out-Null

$env:NODE_ENV = 'development'
$env:LOG_LEVEL = 'debug'
$env:LOG_PRETTY = 'false'
$env:LOG_FILE = 'observability/local/api.ndjson'

npm run start:dev
```

Mantenha esse terminal aberto. O Pino escreve eventos JSON em
`observability/local/api.ndjson`. O nível `debug` inclui as sondas de
readiness bem-sucedidas, úteis para reconstruir o rastreamento.

### 2. Prepare o certificado e o token ADMIN

Abra um segundo terminal na raiz da API. Confirme que o readiness retorna
`200` e que o arquivo de log existe antes de subir os coletores:

```powershell
curl.exe -k -i https://localhost:3000/health/ready
Test-Path observability/local/api.ndjson -PathType Leaf
```

Copie o certificado **público** usado pela API e faça login. O exemplo usa o
certificado padrão local para `localhost`. Se você usa TLS personalizado,
forneça em `api-ca.pem` o certificado público ou a CA que permite validar
o certificado servido pela API. A configuração do Prometheus usa
`host.docker.internal:3000` para alcançar o host e valida o nome `localhost`
no certificado.

```powershell
Copy-Item certs/cert.pem observability/local/api-ca.pem

$admin = Get-Credential -Message 'Informe o e-mail e a senha do ADMIN local'
$login = Invoke-RestMethod `
  -Uri 'https://localhost:3000/api/auth/login' `
  -Method Post `
  -SkipCertificateCheck `
  -ErrorAction Stop `
  -ContentType 'application/json' `
  -Body (@{
    email = $admin.UserName
    password = $admin.GetNetworkCredential().Password
  } | ConvertTo-Json)

if (-not $login.accessToken) { throw 'O login não retornou o access token' }
[IO.File]::WriteAllText(
  (Join-Path $PWD 'observability/local/admin.jwt'),
  $login.accessToken
)
```

O `-SkipCertificateCheck` é usado no login com certificado local. O
Prometheus valida o TLS com `api-ca.pem`. A pasta `observability/local/` é
ignorada pelo Git. Mantenha o JWT e a chave privada fora de commits e capturas.

### 3. Inicie e verifique os coletores

```powershell
docker compose -f observability/compose.yml up -d
docker compose -f observability/compose.yml ps
docker compose -f observability/compose.yml logs -f logstash
```

O `up -d` executa os coletores em segundo plano. Saia do acompanhamento dos
logs com `Ctrl+C`. Abra [Targets no Prometheus](http://localhost:9090/targets)
e aguarde `pixpro-api` ficar **UP**. O Prometheus coleta `/api/metrics` a
cada 10 segundos. Na tela de consultas em
[localhost:9090](http://localhost:9090), execute:

```promql
health_dependency_up{dependency="kafka"}
```

O valor `1` indica que a sonda TCP do Kafka passou. O valor `0` indica falha
na sonda. O Logstash lê o arquivo da API e apresenta os eventos JSON na saída
do contêiner. Para gerar um evento e encontrá-lo no Logstash, consulte
`/health/ready` novamente, copie o valor de `X-Request-Id` e filtre:

```powershell
$requestId = 'COLE-O-X-REQUEST-ID'
docker compose -f observability/compose.yml logs --no-color --no-log-prefix logstash |
  Select-String -SimpleMatch $requestId
```

### Diagnóstico e encerramento

- **Redis com `ECONNREFUSED` ou banco inacessível.** Confira as portas em
  `docker compose ps`. Para uma API no host, espere ver a porta publicada,
  por exemplo `0.0.0.0:6379->6379/tcp` para o Redis. Se aparecer só
  `6379/tcp`, aplique as portas do Compose local com
  `docker compose up -d --force-recreate --wait mongodb mongodb-read redis kafka`.
  Esse comando reinicia as dependências e preserva os volumes nomeados.
- **Target DOWN com `401` ou `403`.** Renove o token refazendo o login da
  etapa 2 com uma conta ADMIN e confira o próximo scrape. Se você substituiu
  o arquivo por outro, recrie o contêiner para atualizar a montagem com
  `docker compose -f observability/compose.yml up -d --force-recreate prometheus`.
- **Target DOWN com erro de conexão ou certificado.** Confirme que a API
  responde em `https://localhost:3000/health/ready` e que o certificado em
  `api-ca.pem` valida o nome `localhost`. Se usar outra porta, ajuste também
  o destino em [prometheus.yml](observability/prometheus.yml).
- **Logstash sem eventos.** Confirme que `observability/local/api.ndjson`
  é um arquivo e está recebendo linhas. Confira o pipeline com
  `docker compose -f observability/compose.yml logs --tail 50 logstash`.

Para encerrar apenas os coletores, use
`docker compose -f observability/compose.yml stop`. Para retomá-los, use
`docker compose -f observability/compose.yml up -d`. Enquanto o Prometheus
estiver parado, ele deixa de coletar novas amostras. Consulte o
[relatório de observabilidade](docs/observabilidade-readiness.md) para
reproduzir a parada controlada do Kafka e interpretar os sinais.

## API Documentation

With the application running, Swagger documentation is available at `https://localhost:3000/api/docs`.

## Arquitetura e leitura do código

O ponto de entrada é `src/main.ts`: o NestJS cria a aplicação HTTPS, configura
o logger, chama `configureApp` e inicia o listener seguro. O módulo WebSocket
aceita upgrades WSS nesse mesmo listener. `src/app.module.ts`
compõe os módulos e as conexões MongoDB. Cada módulo de domínio segue, em geral,
o fluxo **Controller → Service → modelo/provider**: controllers mapeiam rotas
HTTP e extraem dados com decorators como `@Body()`, `@Param()`, `@Query()` e
`@CurrentUser()`; services concentram regras de negócio e acesso às dependências.
O detalhamento das classes e relações está no [guia de módulos](docs/README.md).

| Módulo          | Responsabilidade                                                                   |
| --------------- | ---------------------------------------------------------------------------------- |
| `auth`          | Cadastro, login, JWT/refresh, recuperação de senha, papéis e limites por Redis.    |
| `users`         | Contas e autorização; `cqrs/` mantém a projeção de leitura e seu cache.            |
| `projects`      | Projetos por proprietário, filtros, paginação e remoção lógica.                    |
| `batches`       | Upload em lote, persistência de metadados e publicação de eventos.                 |
| `images`        | Consulta, atualização de estado e exclusão de imagens e arquivos armazenados.      |
| `storage`       | Contrato e seleção entre armazenamento local e Cloudinary.                         |
| `events`        | Publicação de eventos em Kafka e implementação alternativa em memória.             |
| `processing`    | Consumo de eventos, retentativas, circuit breaker, DLQ e processamento de imagens. |
| `health`        | Endpoints de liveness/readiness e verificações de dependências externas.           |
| `notifications` | Adaptadores de notificação locais para fluxos de autenticação.                     |
| `shared`        | Configuração, conexão de dados, logging, validação e tratamento global de erros.   |

### Convenções de framework

- `@Module()` registra controllers e providers; `imports` conecta módulos e
  `exports` torna providers disponíveis para outros módulos.
- `@Injectable()` habilita a injeção de dependências do NestJS. `@InjectModel()`
  fornece um modelo Mongoose registrado por `MongooseModule.forFeature()`.
- `ValidationPipe` transforma parâmetros de entrada em DTOs e executa as regras
  de `class-validator`; decorators `@ApiProperty*` também descrevem esses DTOs
  no OpenAPI/Swagger.
- Consultas Mongoose como `find()`, `sort()`, `skip()` e `limit()` montam uma
  busca paginada; `exec()` executa a consulta e `save()` persiste um documento.
- Guards verificam autenticação/autorização antes do handler; decorators
  específicos do projeto como `@CurrentUser()` e `@Roles()` fornecem a
  identidade e os papéis usados nessa decisão.

## Storage

A camada de storage fica em `src/modules/storage`. Os consumidores injetam o `StorageProvider` pelo token `STORAGE_PROVIDER` e nunca dependem de uma implementação concreta.

| Variável                                                               | Descrição                                                                            |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `STORAGE_PROVIDER`                                                     | `local` ou `cloudinary`. Vazio: `local` fora de produção e `cloudinary` em produção. |
| `STORAGE_LOCAL_DIR`                                                    | Diretório do provider local (padrão `./tmp/storage`, criado automaticamente).        |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Obrigatórias com `cloudinary`. Sem elas a API recusa iniciar.                        |

### Roteiro manual (sem Cloudinary)

1. Copie o `.env.example` para `.env` e defina `STORAGE_PROVIDER=local` e `STORAGE_LOCAL_DIR=./tmp/storage`.
2. Rode `npm run storage:smoke` e confirme que todas as etapas mostram `OK`.
3. Confirme que a pasta `./tmp/storage` foi criada. O arquivo `smoke/<uuid>.png` aparece durante o teste e some ao final.
4. Suba a API com `npm run start:dev` e confirme nos logs `Storage provider selected: local` e que a aplicação iniciou sem erros.
5. Defina `STORAGE_PROVIDER=cloudinary` sem credenciais e suba a API. Ela deve recusar iniciar com a mensagem `STORAGE_PROVIDER "cloudinary" requires CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET to be set`.

### Testes de storage

- Unitários e de contrato: `npm test -- src/modules/storage`
- E2E com disco real e falha de configuração: `npx jest --config ./test/jest-e2e.json --runInBand test/storage`
- E2E com Cloudinary real (opcional): defina `CLOUDINARY_TEST_CLOUD_NAME`, `CLOUDINARY_TEST_API_KEY` e `CLOUDINARY_TEST_API_SECRET`. Sem eles o teste fica em `skip`.
