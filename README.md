# OpenPanel for Dopame OS

产品分析平台（Mixpanel / Plausible 替代）的 Dopame OS 完整迁移版本：单应用统一拉起 `api`、`worker`、`dashboard` 三个 OpenPanel 进程，并随包内置 PostgreSQL、ClickHouse、Redis 三个服务以及一个内嵌官方 Web SDK（`op1.js`）的交互式测试页。

## 原项目

- 仓库地址：https://github.com/Openpanel-dev/openpanel
- 固定版本：`v3.32.0`（提交 `21e87d3388b51e7fc8cd6e219709ab2162f2ae60`，作为 `upstream/` git 子模块引入）
- 许可证：AGPL-3.0（见根目录 `LICENSE`）

## 改了什么

所有对上游源码的修改均以独立补丁保存在 `patches/` 中，构建时自动打到临时构建副本，不直接改写 `upstream/` 子模块：

1. **`patches/0001-redis-unix-socket.patch`**（`packages/redis/redis.ts`）
   - 原因：Dopame OS 推荐随包原生服务优先走 `$ACDE_APP_SOCKETS` 下的 AF_UNIX 套接字；上游 `createRedisClient` 只按 TCP URL 构造 `ioredis`。
   - 改动：当 `REDIS_URL` 以 `unix://` 或 `/` 开头时，以 `{ path }` 选项创建 `ioredis` 连接（同时兼容 BullMQ 队列和 pub/sub）。

2. **`patches/0002-redis-events-transport.patch`**（`packages/core/src/modules/ingest/src/kafka.ts`、`packages/core/src/index.ts`、`apps/api/src/main.ts`）
   - 原因：上游 v3.32.0 默认强依赖 Redpanda/Kafka 作为事件传输总线，但 Redpanda 许可证不允许随包且不在本项目服务清单内。
   - 改动：当 `KAFKA_BROKERS` 未设置时，`/track` 生产者将事件写入 Redis 队列 `openpanel:ingest:events`，`worker` 进程通过 `BLPOP` 消费并走完全相同的 `createIncomingEventHandler` 与持久化窗口写入 ClickHouse，同时在消费后触发防抖刷新（300ms），使实时面板、漏斗与用户画像在 ~1 秒内即可看到最新事件。配置 `KAFKA_BROKERS` 时原 Kafka 路径保持不变。

3. **`patches/0003-acde-local-auth-and-ingest.patch`**（`packages/core/src/modules/auth/src/cookie-domain.ts`、`packages/core/src/modules/ingest/src/client-auth.ts`）
   - 原因：Dopame OS 页面来源为 `http://acde.local` 且仅同源请求发送/保存 Cookie；内置 SDK 测试页从 `http://acde.local` 上报事件时，新建项目的域名通常不是 `acde.local`。
   - 改动：`parseCookieDomain` 对 `acde.local` / `*.local` 返回 host-only Cookie（`domain: undefined, secure: false`）；在 `ALLOW_ACDE_LOCAL_ORIGIN=true` 下允许来自 `http://acde.local` 的内置测试页使用合法 `clientId` 完成事件采集。

4. **`patches/0004-dashboard-bun-preset.patch`**（`apps/start/vite.config.ts`）
   - 原因：Dopame OS 运行时基于 Bun，默认不含独立 Node.js 运行时；上游 Dashboard 写死 Nitro `node-server` preset。
   - 改动：允许通过环境变量 `NITRO_PRESET=bun` 构建可直接由 Bun 运行的 TanStack Start 独立服务端产物。

5. **`patches/0005-a11y-semantic-labels.patch`**（`apps/start/src/components/ui/data-table/data-table.tsx`、`apps/start/src/components/sidebar.tsx`、`apps/start/src/components/report/sidebar/ReportSeries.tsx`）
   - 原因：Dopame OS 总管 AI 仅依赖页面无障碍语义树（角色与可读名称）操作元素，上游的数据表格可点击行（如用户画像列表行）仅在 `<tr>` 上绑 `onClick`、缺少按钮角色与名称，部分图标/遮罩按钮也未写 `aria-label`。
   - 改动：为可点击数据行补充 `role="button"`、`tabIndex={0}`、键盘 Enter/Space 触发与含姓名/邮箱/ID 的 `aria-label`；为侧边栏遮罩与菜单切换按钮、报表步骤拖拽按钮补全无障碍标签。

### 适配层（`src/` 与 `scripts/`）

- `src/server.ts`：主后端入口（监听 `PORT=3000`，由 Dopame `acdev 1.2.3` 运行时自动改写为 `$ACDE_APP_SOCKETS/3000.sock`，配置 `lifetime: "app"`），负责：
  - 首次启动展示实时进度页（通过 `/proc/self/mountinfo` 自动绕开 `bwrap` `tmpfs` 内存盘，将运行时解压到真实持久化磁盘并顺序解压显示 `(1/6)...(6/6)` 进度），后台拉起 PostgreSQL（原生 `Bun.SQL` 执行 166 条迁移，零 Wasm 内存开销）、Redis（纯 glibc 编译版）、ClickHouse（适配沙箱 `pids.max` 线程池配额）；
  - 同一应用内拉起并守护 `api + worker`（统一 `ROLE=all` 进程，节省 ~350 MB 内存与双倍启动耗时）与 `dashboard` 进程；
  - 同源反向代理（`/_api/*` 含 HTTP、Origin 归一化与 `/_api/live/*` WebSocket 转发到后端，`/testbed` 提供内置 SDK 测试页，`/studio` 提供扩展工具箱，其余路径转发到 `dashboard` 并自动注入 `/_acde/overlay.js` 且将前端硬跳转改写为原地软导航以避免 `acdes 1.2.3` 触发 `SIGTERM`）；
  - 收到 `SIGTERM`/`SIGINT` 时优雅停止所有子进程与随包数据库服务。
- `src/testbed.ts`：内置 SDK 测试页（`/testbed`），内嵌官方 `op1.js`（`/_op-sdk/op1.js`），支持自动读取当前登录用户的项目与 `clientId`、上报页面访问、自定义事件、两步漏斗事件、用户画像 `identify` / `increment` 以及实时上报日志。
- `src/studio.ts` & `src/features/*`：Dopame 扩展工具箱（`/studio`），实现 4 项原项目 UI 未提供的新功能（实时埋点抓包与重放、可视化场景数据模拟器、ClickHouse 只读 SQL 探索器、多格式离线分析报告导出）。
- `src/actions-api.ts` & `src/dopame-overlay.ts`：提供顶部桌面导航栏（快捷切换概览/实时/仪表盘/画像/事件、页内弹层打开 SDK 测试页与扩展工具箱、应用内打开链接、随包服务健康监控）、Dopame OS `acde-dom` 渲染与 Web Animations 兼容层、默认中文界面本地化以及 7 个 `acde:actions` 总管调用处理器。
- `scripts/prepare-runtime.ts`：可复现构建脚本，校验 SHA-256 并下载/编译打包 Linux x86_64 的 PostgreSQL 16.4.0、纯 glibc Redis 7.2.5（附带 OpenSSL 3 兜底库供 Prisma 引擎使用）、ClickHouse 26.1.3.52，应用 `patches/*.patch` 并构建 OpenPanel 后端/前端后封装为 6 个常规 `.tar.gz` 归档与 `manifest.json` 写入 `runtime/`（体积更小、零断链，首次启动时顺序解压到真实磁盘持久化路径，后续启动直接复用）。

## 服务

### 随包带的（全部运行在 Linux x86_64，数据落盘至真实持久化磁盘，不写安装目录或 `tmpfs`）

| 服务 | 版本 | 通信方式 | 数据目录 |
| --- | --- | --- | --- |
| **PostgreSQL** | 16.4.0（portable amd64） | **AF_UNIX 套接字**：`$ACDE_APP_SOCKETS/.s.PGSQL.5432`（13 字节，`listen_addresses=''`，`dynamic_shared_memory_type=mmap`） | `<dataDir>/pgdata` |
| **Redis** | 7.2.5（纯 glibc amd64） | **AF_UNIX 套接字**：`$ACDE_APP_SOCKETS/redis.sock`（10 字节，`port 0`） | `<dataDir>/redisdata` |
| **ClickHouse** | 26.1.3.52（static amd64） | **127.0.0.1 动态空闲端口**（仅绑定 `127.0.0.1`，启动时通过临时监听原子分配 3 个不冲突端口供 HTTP/TCP/Interserver 使用） | `<dataDir>/chdata` |

### 应用内进程

- `api + worker`（`ROLE=all`）：单进程统一承载 HTTP + tRPC + better-auth + `/track` + `/live/*` WebSocket 与 ClickHouse 代码迁移、Redis 事件队列消费、BullMQ 与缓冲刷盘任务，绑定 `127.0.0.1` 动态空闲端口，由网关按 `/_api/*` 同源代理。
- `dashboard`（TanStack Start Nitro Bun 独立服务）：SSR + 控制台前端，绑定 `127.0.0.1` 动态空闲端口，通过 `API_URL=http://acde.local/_api`（浏览器端同源）和 `API_URL_SSR=http://127.0.0.1:<apiPort>`（SSR 服务端）与后端通信。

### 现场安装的

- 无。所有必需依赖（PostgreSQL、ClickHouse、Redis、Prisma CLI、OpenPanel API/Worker/Dashboard）均随包运行，无需现场安装任何外部服务。

## 安装与构建

```sh
# 1. 拉取仓库与上游子模块
git clone --recursive https://github.com/0x00-Migration/app-openpanel-liugu2023.git
cd app-openpanel-liugu2023

# 2. 安装依赖（postinstall 会自动执行 scripts/prepare-runtime.ts，下载校验 PG/Redis/CH、打补丁并构建 runtime/）
bun install

# 3. 校验并打包 Dopame 应用（固定使用 acdev 1.2.3）
acdev check --platform linux
acdev build
```

> 干净 Dopame OS 1.2.3 下的预期行为：装好应用直接打开即可使用，无需手动装依赖、改配置或敲命令；首次冷启动约 15–30 秒自动解压运行时并初始化 PostgreSQL / Redis / ClickHouse 与迁移，完成后自动进入控制台，后续重开直接复用 `$ACDE_APP_DATA` 持久化数据与已解压运行时。
> 如需跳过或强制重建随包运行时，可设置 `SKIP_PREPARE_RUNTIME=1` 或 `FORCE_PREPARE_RUNTIME=1 bun run prepare-runtime`。
> 本地端到端自测（不依赖桌面窗口，完整验证 4 条核心功能 + 7 个总管 action 链路 + 4 个新功能 + 重启数据持久化）：
> ```sh
> bun run scripts/verify-e2e.ts
> ```

## 核心功能怎么验

打开 OpenPanel 应用（首次冷启动约需 15–30 秒完成 PostgreSQL/ClickHouse 初始化与数据库迁移，进度页就绪后自动跳转）：

1. **注册登录并建项目**
   - 在登录页切换到注册（Sign up），填写邮箱、密码与姓名完成注册并自动登录（无需邮件验证）。
   - 在引导页填写组织名称与项目名称（例如 `Demo Store`），域名可填 `http://acde.local` → 创建成功后自动进入项目控制台；关闭应用重开后登录态、组织与项目均保留。

2. **测试页上报事件，实时面板出现**
   - 点击右下角 Dopame 工具栏中的 **「SDK 测试页」**（或访问 `/testbed`），页面自动选中当前项目并初始化内嵌的 `op1.js` SDK。
   - 点击 **「上报页面访问 (screen_view)」** 或 **「上报自定义事件」**，下方上报日志显示 `OK 200 track`。
   - 点击测试页顶部 **「实时面板」**（Realtime）→ 约 1–2 秒内可见刚才上报的实时访客、事件流与活跃会话。

3. **建一个两步漏斗报表**
   - 在 **「SDK 测试页」** 的「3. 两步漏斗事件模拟」区域点击 **「一键上报两步完整旅程」**（依次上报 `view_product` → `checkout_completed`）。
   - 点击顶部 **「漏斗报表」** 进入仪表盘/报表，新建报表并选择 **Funnel（漏斗）** 图表类型，添加步骤 1 `view_product` 与步骤 2 `checkout_completed` 并保存 → 图表正确显示两步漏斗人数与转化率；重启应用后报表仍保留。

4. **查看一个用户的画像**
   - 在 **「SDK 测试页」** 的「4. 识别用户画像 (identify)」区域确认用户信息（如 `profileId: user_alice_001`、`Alice Chen`、`alice@example.com`），点击 **「识别用户画像 (identify)」**。
   - 点击顶部 **「用户画像」**（Profiles → Identified），点击 `Alice Chen` → 可查看完整用户属性（邮箱、姓名、`plan`、`company` 等自定义字段）、统计指标与事件时间线；重启应用后画像数据完整保留。

## 新功能

以下 4 项均为原项目网页端未提供、面向产品分析与埋点调试的新增功能，全部整合在 **「扩展工具箱」**（右下角 Dopame 工具栏点击「扩展工具箱」或访问 `/studio`）：

1. **实时埋点抓包与重放调试器（Live Event Inspector & Replay）**
   - 用途：网关层实时截获最近 200 条发往 `/_api/track` 与 `/track` 的原始埋点请求，记录 HTTP 状态码、处理耗时（ms）、事件类型/名称、完整 JSON 请求与响应体及被拒原因（如 CORS/过滤校验失败），支持按关键字或状态筛选以及**一键重放（Replay）**任意历史请求。
   - 验证步骤：先在 `/testbed` 上报一条事件 → 打开「扩展工具箱」第 1 个标签页「实时埋点抓包与重放」→ 列表中可见刚才的事件状态与耗时 → 点「查看详情」查看原始请求/响应 JSON → 点「重放」后列表中出现一条新的 `200` `/track (replay)` 记录。

2. **可视化场景数据模拟器（Demo Journey Seeder）**
   - 用途：原项目仅提供开发者 CLI（`bun run seed`），装好应用时图表和画像均为空。本功能支持在界面内选择业务场景预设（电商三步漏斗、SaaS 四步漏斗或自定义多步漏斗）、设置模拟用户数（1–50）与单步转化率，通过真实 `/track → Redis → worker → ClickHouse` 管线批量写入带属性的访客画像与多步漏斗事件。
   - 验证步骤：打开「扩展工具箱」第 2 个标签页「可视化场景数据模拟器」→ 选择电商预设、用户数 10、转化率 70% → 点击「一键生成模拟旅程数据」→ 页面提示生成 10 个画像与对应事件数 → 返回控制台的实时面板、漏斗与用户画像页，立即可见真实转化阶梯与多位已识别用户。

3. **ClickHouse 只读 SQL 探索器（SQL Playground）**
   - 用途：原项目自托管端没有内置 ClickHouse 查询台，排查底层表数据需要连终端。本功能直接向随包 ClickHouse `openpanel` 库执行受 `readonly=1` 与写入关键字黑名单双重保护的只读 SQL 查询（支持 `SELECT` / `WITH` / `SHOW` / `DESCRIBE`），内置 5 个常用分析模板（事件 TOP、最近明细、用户画像、两步漏斗、表体积诊断），支持表格渲染与结果一键导出 CSV。
   - 验证步骤：打开「扩展工具箱」第 3 个标签页「ClickHouse SQL 探索器」→ 点击预设模板「事件 TOP 统计」→ 点击「执行查询 (SELECT)」→ 表格展示实时统计结果与查询耗时；尝试执行 `DROP TABLE events` 会被只读保护拦截报错；点击「导出结果为 CSV」可导出查询结果。

4. **多格式离线分析报告导出（CSV / JSON + `acde:fs`）**
   - 用途：一键将当前项目的事件明细（`events.csv`）、用户画像列表（`profiles.csv`）以及含实时数据与服务状态的综合报告（`report.json`）导出为离线文件；在 Dopame OS 环境下优先通过 `acde:fs` 写入应用私有目录 `private/`，浏览器环境下自动触发下载，并在界面即时预览内容。
   - 验证步骤：打开「扩展工具箱」第 4 个标签页「多格式离线报告导出」→ 分别点击「导出事件明细 (events.csv)」「导出用户画像 (profiles.csv)」「导出完整分析报告 (report.json)」→ 下方预览区展示真实表头/数据并提示已保存至 `private/`（或触发下载）。

> 此外，应用还在右下角工具栏提供「打开链接」（无地址栏窗口跳转分享链接）与「服务状态」（查看随包 PostgreSQL/Redis/ClickHouse 与三进程健康状态）两项基础适配工具。

## 总管

- **总管能操作**：
  - 通过 `patches/0005-a11y-semantic-labels.patch` 为 OpenPanel 控制台的可点击表格行（用户画像列表等）补齐 `role="button"`、`tabIndex`、键盘操作与包含姓名/邮箱的 `aria-label`，并为侧边栏菜单/遮罩按钮及漏斗步骤拖拽按钮补全可读标签；
  - 内置 SDK 测试页（`/testbed`）、扩展工具箱（`/studio`）及浮层工具栏/对话框全部采用原生 `<button>`、`<a>`、`<input>`、`<select>`、`<label>`、`role="tab"`/`tabpanel`/`dialog`/`status`/`log` 与清晰中文 `aria-label`。
- **总管能调用**（已在 `acde.config.jsonc` 的 `actions` 中按 `acdev 1.2.3` Schema 声明，并在启动页与所有业务页的 `/_acde/overlay.js` 中通过 `acde:actions` 尽早登记全部 7 个处理函数，冷启动时自动等待服务就绪并回报进度，覆盖全部 4 条核心功能）：
  1. `register_account`：在当前窗口内注册新账号并自动登录（已存在则自动登录），写入同源 Session Cookie 并返回登录态与用户 ID。示例调用：*“帮我在 OpenPanel 用 `demo@example.com` 注册并登录一个账号”*。
  2. `list_projects`（只读）：列出当前已登录账号下的组织、项目及 `clientId`。示例调用：*“列出 OpenPanel 里我当前有哪些项目和它们的 clientId”*。
  3. `create_project`：在当前组织（首次使用自动新建组织）下创建项目并返回 `projectId`、`organizationId`、`clientId`、`dashboardPath`。示例调用：*“在 OpenPanel 新建一个叫 Demo Store 的网站项目”*。
  4. `track_test_event`：向指定项目通过真实 `/track` 接口上报 `track` 或 `identify` 事件。示例调用：*“给 Demo Store 项目上报一条 `view_product` 事件，并识别用户 `user_alice_001`”*。
  5. `get_realtime_stats`（只读）：查询指定项目的实时在线人数、最近事件与活跃会话。示例调用：*“查看 OpenPanel 当前项目的实时在线访客和最近事件”*。
  6. `create_funnel_report`：创建并保存多步（如两步）漏斗报表，同时计算并返回各步骤人数与转化率（`funnelSummary`）及打开路径。示例调用：*“在 OpenPanel 建一个从 `view_product` 到 `checkout_completed` 的两步漏斗报表”*。
  7. `get_user_profile`（只读）：查看指定 `profileId` 的完整画像、指标与页面路径，或不传 `profileId` 时列出已识别用户列表。示例调用：*“查看 OpenPanel 中用户 `user_alice_001` 的完整画像和属性”*。

## 已知差异与说明

- 本迁移针对单机桌面使用场景，将上游的事件总线从需要外部 Redpanda/Kafka 替换为随包 Redis 队列（保持完整的 `api → Redis → worker → ClickHouse` 异步管线），避免引入不兼容开源许可证的外部组件。
- 上游可选的第三方云功能（OAuth 社交登录、SMTP/Resend 邮件、S3/GCS 导出、Slack/Polar 集成、AI 助手）需要外部密钥或云服务，默认未启用，不影响所有核心分析功能。
- GeoLite2 离线 IP 地理库（`.mmdb`）未内置，本地回环上报的事件城市/国家字段为空，不影响事件采集、实时面板、漏斗与用户画像功能。

## AI 工具

- Claude Code（架构调研、补丁编写、适配层开发、端到端自动化验证）
- Antigravity（Dopame OS 1.2.3 真机沙箱适配、纯 glibc Redis 编译、原生 Bun.SQL 迁移、软路由与 acde-dom UI 兼容修复）
