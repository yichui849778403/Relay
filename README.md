<div align="center">
  <img src="src-tauri/icons/128x128.png" width="76" height="76" alt="Relay Logo" />
  <h1>Relay</h1>
  <p><strong>轻量级 HTTP/HTTPS 抓包、重放、Fuzz 与跨机 MCP 控制台</strong></p>
  <p>
    纯内存零残留 · 免配置隔离浏览器 · 三层流量过滤与劫持 · 重放与并发 Fuzz · 默认只读 + 跨机 Token 鉴权 MCP
  </p>
</div>

---

**Relay** 是一款面向授权安全测试、接口复测与协议调试场景的轻量级 Windows 桌面工具（Rust + Tauri v2 单文件可执行程序）。它基于 Tokio 异步网络内核提供本地 HTTP/HTTPS 代理抓包、三层流量过滤与劫持、内存全文检索及重放 / 并发 Fuzz 工作台，并通过内置 MCP 服务将流量检索、报文分析与受控重放能力暴露给本地或远程 AI Agent。

## 界面预览

### 1. 抓包、三层过滤与正文全文检索

顶部紧凑工具栏集中管理视图切换（抓包 / 重放与 Fuzz / 设置）、代理监听启停、免配置 Chrome 启动、MCP 启停、只读/发包门禁与主题切换；主视图内置采集过滤、劫持引擎与展示筛选三层流量处理流程，并支持对请求与解码后的响应正文进行全文检索。

![Relay 抓包与三层过滤预览](docs/screenshot-proxy.png)

### 2. AI 意图全链路留痕与人工复核（`purpose` / `note`）

通过内置 MCP 协同测试时，AI 调用 `relay_send_request` 主动发包强制要求填写发包目的（`purpose`），通过 `relay_push_to_workbench` 推送待测请求时可附带验证思路（`note`），并在历史流量、报文详情与重放工作台三处全程留痕、可检索、可审计：

- **历史流量列表**：AI 发起的请求在序号列标记紫色 `AI` 徽标、在路径列左侧展示意图标签，便于区分人工流量与 AI 请求，并支持在顶部搜索框按意图关键字检索。
- **报文详情页**：选中 AI 流量后，请求/响应区上方常驻完整的「AI 发包目的」提示条（长意图不截断），便于对照完整报文逐包复核。
- **重放 / Fuzz 工作台**：AI 推送待测请求或从历史 AI 流量转入工作台时，标签页顶部常驻「AI 说明」提示条，保留修改点与验证思路供人工审阅后再决定是否发送。

![Relay AI 意图溯源预览](docs/screenshot-ai-intent.png)

### 3. 重放与并发 Fuzz 二合一工作台

支持多标签页单次重放与基于 `§payload§` 标记的并发 Fuzz 测试，响应区提供原文 / JSON 美化 / HEX / HTML 预览及选中内容快捷解码条，结果表支持按状态码、长度与耗时排序。

![Relay 重放与 Fuzz 工作台预览](docs/screenshot-workbench.png)

### 4. 代理监听、转发链与内置 MCP 设置

在设置页集中管理代理监听地址与端口、上游转发代理（HTTP / SOCKS5）、Root CA 导出、内存记录上限、界面主题，以及内置 MCP 服务的监听范围、Token 鉴权与发包权限策略。

![Relay 代理与内置 MCP 设置预览](docs/screenshot-settings.png)

## 核心特性

- **纯内存存储与轻量化运行**
  - 基于 Rust + Tokio 异步网络内核与 Tauri v2 原生桌面框架构建，打包为绿色便携可执行程序。
  - 抓包历史默认仅驻留内存环形队列（默认上限 5000 条），退出应用后自动清空，不在磁盘保留历史流量数据库；本地仅持久化轻量配置文件（`%APPDATA%\Relay\config.json`）与 Root CA。
  - 支持浅色 / 深色 / 跟随系统三种界面主题；职责单一、无外部平台绑定，可独立使用或与任意 MCP 客户端配合。
- **免配置隔离浏览器与灵活代理链**
  - 点击顶栏「免配置 Chrome」可自动启动代理并拉起独立隔离目录的 Chrome（自动忽略证书错误、禁用地址栏联想与后台遥测流量），不干扰日常浏览器配置；支持切换是否保留临时登录态，关闭软件自动清理临时目录。
  - 支持配置 `http://` 与 `socks5://` 上游转发代理（含账号密码认证与连通性延迟检测），便于串联上游代理、内网隧道或被动扫描器。
  - 支持一键导出 `relay-ca.crt` 根证书，将代理监听地址切换为 `0.0.0.0` 后可承接局域网移动设备或本机桌面端流量。
- **三层流量过滤与劫持机制**
  ```text
  客户端流量
    ├─▶ ① 采集过滤器（决定抓不抓）── 静态资源与浏览器背景噪声直接透传，不记入内存、不触发拦截
    ├─▶ ② 劫持引擎（决定停不停）  ── 自动放行 / 条件劫持（精准断点或触发器模式）/ 手动劫持
    └─▶ ③ 展示筛选器（决定看不看）── 临时只展示或屏蔽（Host / 路径 / 后缀 / 状态码范围），不删除原数据
  ```
  - 历史流量默认按时间倒序置顶并支持表头排序，右键行支持发送到重放/Fuzz、复制 cURL、临时只看/隐藏 Host 或加入不采集规则。
  - 顶部搜索框开启「搜正文」后，可全文检索内存中所有请求及解压/转码（支持 `gzip` / `deflate` / `br` 及 `UTF-8` / `GBK`）后的响应正文，并直接预览命中片段。
- **重放与并发 Fuzz 二合一工作台**
  - 任意历史记录、响应区或劫持包均可一键发送到工作台多标签页。
  - **单次重放**：无 `§` 标记时按 `Ctrl+Enter` 直接发送并自动修正 `Content-Length`；响应区支持原文 / JSON 美化 / HEX / HTML 预览；选中报文任意文本即时弹出 **URL / Base64 / Unicode / JWT** 快捷解码条。
  - **并发 Fuzz**：选中参数点击「插入标记」包裹 `§payload§` 即自动切换为 Fuzz 模式（支持单个或全部清除）；内置手动列表、数字序列（支持步长与补零）与本地字典文件，多标记支持交叉乘积（Cluster Bomb）与同步配对（Pitchfork），基于 Tokio 异步并发池调度发包，结果表支持按状态码 / 长度 / 耗时排序并一键开新标签重放。

## 内置 MCP 服务

- 默认绑定本机 `127.0.0.1`（默认端口 `18083`），应用启动时默认关闭监听，可通过顶栏 **`启动 MCP`** 胶囊或设置页一键启停，关闭时零端口占用。
- **安全边界与默认只读**：默认处于「只读模式」，仅放行状态查询、流量检索、报文读取及向桌面工作台推送待测请求；需人工通过顶栏或设置页切换为「允许 AI 发包」后，`relay_send_request` 才允许执行实际发包。
- **支持本机 / 局域网跨机访问**：当 AI Agent 运行在局域网其他机器或容器时，可在设置页将监听范围切换为 **局域网 (`0.0.0.0`)** 或 **指定网卡 IP**。非回环监听模式会自动强制启用 32 位随机 Token 鉴权（同时支持 URL `?token=<token>` 查询参数与 `Authorization: Bearer <token>` 请求头）。
- 同时提供 **Streamable HTTP (`/mcp`)**、**Legacy SSE (`/sse` + `/messages`)** 与健康检查 **`/health`**，点击顶栏 MCP 胶囊右侧复制图标或设置页「客户端配置」即可一键复制客户端 JSON 配置：

```json
{
  "mcpServers": {
    "relay": {
      "url": "http://127.0.0.1:18083/mcp"
    }
  }
}
```

<details>
<summary>局域网跨机连接 & Legacy SSE 客户端配置示例</summary>

局域网 Streamable HTTP（在弹窗中一键复制会自动识别本机物理网卡局域网 IP 并附带随机 Token）：

```json
{
  "mcpServers": {
    "relay": {
      "url": "http://192.168.1.25:18083/mcp?token=<你的Token>"
    }
  }
}
```

Legacy SSE（兼容旧版 MCP 客户端；局域网模式下同样在 URL 末尾附带 `?token=<你的Token>`）：

```json
{
  "mcpServers": {
    "relay": {
      "type": "sse",
      "url": "http://127.0.0.1:18083/sse"
    }
  }
}
```

> 局域网其他机器连接不通时，请在运行 Relay 的 Windows 主机上放行入站端口（管理员 PowerShell）：
> `New-NetFirewallRule -DisplayName "Relay MCP" -Direction Inbound -Protocol TCP -LocalPort 18083 -Action Allow`

</details>

### 暴露的 6 个 MCP 工具

| 工具名 | 权限 | 核心参数 | 说明 |
| --- | --- | --- | --- |
| `relay_status` | 只读 | 无 | 返回代理监听状态、拦截模式、总抓包数、Host 分布统计及 AI 发包权限策略 |
| `relay_list_traffic` | 只读 | `host?`, `path?`, `method?`, `status?`, `source?`, `limit?` | 按条件筛选内存中最新的抓包记录摘要（默认最新在前） |
| `relay_search_traffic` | 只读 | `query` (**必填**), `host?`, `limit?` | 全文检索内存中所有请求及解码后的响应正文，返回命中 ID 与上下文片段 |
| `relay_get_packet` | 只读 | `id` (**必填**), `maxBodyChars?` | 读取指定流量 ID 的完整原始请求与解码后的响应报文（支持截断上限保护上下文） |
| `relay_push_to_workbench` | 协同 | `title?`, `rawHttp?`, `baseRecordId?`, `replacePath?`, `replaceMethod?`, `replaceBody?`, `setHeaders?`, `note?` | 将构造好的待测请求推入桌面工作台新标签页，供人工审阅后再手动发送（支持复用原包 Cookie/Header） |
| `relay_send_request` | 发包 | `purpose` (**必填**), `rawHttp?`, `baseRecordId?`, `replacePath?`, `replaceMethod?`, `replaceBody?`, `setHeaders?`, `followRedirects?`, `timeoutMs?`, `maxBodyChars?` | 发起单次 HTTP/HTTPS 重放并将结果记入历史流量（标记 `AI` 来源与发包目的）；需开启「允许 AI 发包」 |

## 常用快捷键

| 场景 | 快捷键 | 功能 |
| --- | --- | --- |
| 劫持队列 | `Ctrl + →` | 放行当前请求 / 响应 |
| 劫持队列 | `Ctrl + ↑` | 放行请求并拦截其响应（修改返回包） |
| 劫持队列 | `Ctrl + ↓` | 丢弃当前数据包 |
| 重放 / Fuzz | `Ctrl + Enter` | 发送单次重放 / 开始并发 Fuzz |
| 历史流量 | 双击任意行 / 右键 | 发送到工作台 / 快捷过滤与复制 cURL |

## 小程序与移动端抓包配置

- **PC 微信小程序**：在「设置」导出 `relay-ca.crt` 并导入系统受信任根证书 → 点击顶栏「启动监听」（默认 `127.0.0.1:8083`）→ 系统代理或 Proxifier 指向 `127.0.0.1:8083`。
- **安卓手机 / 模拟器**：在「设置」将代理监听主机改为 `0.0.0.0` 并保存 → 导出 `relay-ca.crt` 安装至设备证书 → 点击顶栏「启动监听」→ 设备 Wi-Fi 代理指向 `<电脑局域网IP>:8083`。

## 下载使用（Windows）

前往 [GitHub Releases](https://github.com/yichui849778403/Relay/releases/latest) 下载最新的 `Relay-v*-win-x64.zip` 便携包，解压后双击 `Relay.exe` 即可直接运行（Windows 10 / 11 系统自带 WebView2 Runtime，无需安装）。

## 本地开发与构建

前置环境：Windows 10 / 11（已安装 WebView2 Runtime）、Rust（支持 `x86_64-pc-windows-msvc` 或 `x86_64-pc-windows-gnu`）、Node.js 20+、pnpm。

```powershell
# 1. 安装前端依赖
pnpm install

# 2. 开发模式运行（热重载）
.\scripts\run-dev.ps1

# 3. 构建独立 Release 可执行文件（输出至 release\Relay.exe）
.\scripts\build-release.ps1
```

- 仓库内置 GitHub Actions（[`.github/workflows/release.yml`](.github/workflows/release.yml)），推送 `v*` 标签或手动触发即可使用 MSVC 自动构建单文件便携包 `Relay-v*-win-x64.zip`。
- 使用 `windows-msvc` 构建时会静态内嵌 WebView2Loader，仅需单个 `Relay.exe` 即可运行；若本机使用 `windows-gnu` 工具链构建，需将 `release\Relay.exe` 与同目录 `release\WebView2Loader.dll` 一同放置。

## 合规说明

本项目仅用于已获明确授权的安全测试、网络协议调试、研发联调与教学研究。请严格遵守相关法律法规及目标系统授权范围，不得用于任何未授权目标或违规用途。

## License

[MIT](LICENSE)
