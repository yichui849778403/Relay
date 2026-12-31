<div align="center">

# Relay

**极简、高性能、纯内存零残留的轻量级 HTTP/HTTPS 抓包、重放、Fuzz 与 AI MCP 协同工作台**

![Rust](https://img.shields.io/badge/Core-Rust-000000?style=flat-square&logo=rust)
![Tauri](https://img.shields.io/badge/Desktop-Tauri_v2-24C8DB?style=flat-square&logo=tauri&logoColor=white)
![React](https://img.shields.io/badge/UI-React_19_+_Tailwind_v4-3B82F6?style=flat-square&logo=react&logoColor=white)
![MCP](https://img.shields.io/badge/AI-Built--in_MCP-7C3AED?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-10B981?style=flat-square)
[![Release](https://img.shields.io/github/v/release/yichui849778403/Relay?style=flat-square&label=Release&color=2563EB)](https://github.com/yichui849778403/Relay/releases/latest)

</div>

---

## 为什么做 Relay？

在 AI 辅助安全测试普及的当下，日常很多时候只需要「**快速抓包、手动过登录、复核接口，以及与 AI 协同分析**」。平时最常用的工具是 **Yakit**，Relay 的不少交互逻辑与功能思路也坦诚借鉴了 Yakit 的顺手设计（如免配置浏览器启动、过滤/劫持分工与重放/Fuzz 流程）；但在只需要轻量抓包与复测的场景下，全功能平台往往偏重。

**Relay** 专注做减法，只保留最高频的核心能力：
- **极致轻快**：Rust 异步网络内核 + Tauri v2 原生桌面壳，编译产物仅约 **7.7 MB**，启动内存约 **30 MB**，双击秒开，无重型运行时负担。
- **全中文极简界面**：清爽克制的现代桌面风格，无多余功能堆砌，支持浅色 / 深色 / 跟随系统切换。
- **纯内存零垃圾**：抓包历史仅存于内存环形队列，退出即自动清空，不在磁盘残留庞大历史数据库（仅保存轻量 `config.json` 与 Root CA）。
- **原生高并发**：基于 Tokio 异步并发池，Fuzz 发包流畅稳定，速率完全由你设定的并发数与网络条件决定。

---

## 界面预览

### 抓包、三层过滤与正文全文检索
![Relay Proxy View](docs/screenshot-proxy.png)

### AI 意图全链路留痕与人工复核（`purpose` / `note`）
通过内置 MCP 协同测试时，AI 每一次调用 `relay_send_request` 主动发包都**强制要求填写发包目的（`purpose`）**，通过 `relay_push_to_workbench` 推送待测请求时也可附带验证思路（`note`），在**历史流量、报文详情、重放工作台**三个位置全程留痕、可检索、可审计：
- **① 历史流量列表**：AI 发起的请求在序号列标记紫色 `AI` 徽标、在路径列左侧直接展示紫色意图标签，一眼区分人工浏览与 AI 试探，并支持顶部搜索框直接按 AI 意图关键字检索。
- **② 报文详情页**：选中任意 AI 流量后，请求/响应区正上方常驻完整的「**AI 发包目的**」紫色横条（长意图不截断），对照完整请求与响应逐包复核。
- **③ 重放 / Fuzz 工作台**：AI 推送待测包或从历史 AI 流量转入工作台时，标签页顶部常驻「**AI 说明**」横条，保留 AI 的修改点与验证思路供安全人员审阅后再手动发包。

![Relay AI Intent Traceability](docs/screenshot-ai-intent.png)

### 重放与高并发 Fuzz 二合一工作台
![Relay Workbench View](docs/screenshot-workbench.png)

### 代理、转发链与内置 MCP（支持局域网与 Token 鉴权）
![Relay Settings View](docs/screenshot-settings.png)

---

## 核心特性

### 1. 免配置一键抓包 & 灵活代理链
- **一键免配置启动 Chrome**：点击顶栏「免配置 Chrome」，自动启动代理并拉起独立隔离目录的 Chrome（自动忽略证书错误、禁用地址栏逐字联想与后台遥测杂音），完全不污染日常浏览器；支持一键切换是否保留临时登录态，关闭软件自动清理临时目录。
- **上下游转发代理**：支持配置 `http://` 与 `socks5://` 转发代理（含账号密码认证与一键连通性延迟检测），方便串联科学上网代理、内网隧道或被动扫描器。
- **支持小程序与手机抓包**：设置页支持一键导出 `relay-ca.crt` 根证书，将监听主机改为 `0.0.0.0` 即可承接局域网安卓设备或本机微信小程序流量。

### 2. 清晰的三层流量漏斗
```text
客户端流量
  ├─▶ ① 采集过滤器（决定抓不抓）── 静态资源、Chrome 杂音直接透传，不记入内存、不触发拦截
  ├─▶ ② 劫持引擎（决定停不停）  ── 自动放行 / 条件劫持（精准断点或触发器模式）/ 手动劫持
  └─▶ ③ 展示筛选器（决定看不看）── 临时只展示/屏蔽（Host/路径/后缀/状态码范围），不删原数据
```
- **历史流量体验**：默认最新流量置顶，支持点击表头自由排序；历史行右键可一键「发送到重放/Fuzz」「复制 cURL」「只看/隐藏此 Host」「以后不再抓此 Host」。
- **响应正文全文搜索**：搜索框开启「搜正文」，毫秒级检索内存中所有请求的 Request 与解压/转码（支持 gzip/deflate/br 及 UTF-8/GBK）后的 Response 正文，并直接预览命中片段。

### 3. 重放 & Fuzz 二合一工作台
- **零冗余参数**：任意历史包、响应区或劫持包均可一键发送到工作台（多标签页）。
- **单次重放**：无 `§` 标记时直接按 `Ctrl+Enter` 发送，自动修复 `Content-Length`；响应区支持原文 / JSON 美化 / HEX / HTML 预览；选中报文内任意字符即时弹出 **URL / Base64 / Unicode / JWT** 快捷解码条。
- **高并发 Fuzz**：选中参数点「插入标记」包裹 `§payload§` 即自动切入 Fuzz 模式（支持一键清除全部或单个标记）；内置手动列表、数字序列（支持步长与补零）、本地字典文件，多标记支持交叉乘积（Cluster Bomb）与同步配对（Pitchfork），结果表按状态码/长度/耗时点击排序，任意行可一键开新标签重放。

### 4. 内置轻量 MCP 服务（支持本机与局域网 Token 鉴权）
无需安装 Python / Node 或额外进程，设置页或主界面一键开启，支持 **仅本机 (`127.0.0.1`) / 局域网 (`0.0.0.0`) / 指定网卡 IP** 三种监听范围，关闭时零占用。切换至局域网或非回环网卡时自动强制启用 **32 位随机 Token 鉴权**（支持 URL `?token=...` 与 `Authorization: Bearer`），并内置一键客户端配置弹窗（自动识别本机物理网卡 IP、附带 Windows 防火墙放行命令）。同时兼容 **Streamable HTTP（`/mcp`）** 与 **Legacy SSE（`/sse`）**，提供 6 个精准工具：

| 工具名 | 说明 |
| :--- | :--- |
| `relay_status` | 获取代理运行状态、总抓包数、Host 分布统计及 AI 发包权限策略 |
| `relay_list_traffic` | 按 Host / 路径 / 方法 / 状态码 / 来源筛选最新流量摘要 |
| `relay_search_traffic` | 全文检索内存中所有请求体与解码后的响应正文，返回命中上下文片段 |
| `relay_get_packet` | 获取指定流量 ID 的完整请求与响应报文（支持截断上限保护上下文） |
| `relay_push_to_workbench` | **AI → 人协同**：将 AI 构造好的待测请求推成桌面工作台新标签页，供人工审阅发送 |
| `relay_send_request` | AI 发起单次重放（支持复用指定抓包 ID 的全部 Cookie/Header），**强制要求填写发包目的（`purpose`）**，并自动记入历史流量标为 **`AI`** 及目的徽标便于全程溯源 |

> **安全边界**：默认处于只读协作模式，只有手动开启「允许 AI 主动发包」后，`relay_send_request` 才允许实际发包。

---

## 快速接入 AI 客户端（MCP）

1. 打开 Relay → 点击顶栏 **`启动 MCP`** 胶囊（或右上角「设置」）开启 **内置 MCP 服务**（默认端口 `18083`）；若 Agent 在局域网其他机器上，可在设置页将监听范围切为 **局域网 (`0.0.0.0`)** 或 **指定网卡 IP**（自动强制启用 Token 鉴权）。
2. 如需允许 AI 直接发包复测，点击顶栏 **`只读模式`** 胶囊即可一键切换为 **`允许 AI 发包`**（与设置页开关实时同步）。
3. 点击顶栏 MCP 胶囊右侧复制图标（或设置页「客户端配置」），按需选择 Streamable HTTP / Legacy SSE 与访问 IP，一键复制 JSON 粘贴至支持 MCP 的 AI 客户端配置中：

```json
{
  "mcpServers": {
    "relay": {
      "url": "http://127.0.0.1:18083/mcp"
    }
  }
}
```

> 局域网模式下生成的 URL 会自动附带 `?token=<32位随机Token>`（亦支持 `Authorization: Bearer` 请求头），客户端配置弹窗内同步提供一键复制 Windows PowerShell 防火墙放行命令。

---

## 常用快捷键

| 场景 | 快捷键 | 功能 |
| :--- | :--- | :--- |
| 劫持队列 | `Ctrl + →` | 放行当前请求 / 响应 |
| 劫持队列 | `Ctrl + ↑` | 放行请求并拦截其响应（修改返回包） |
| 劫持队列 | `Ctrl + ↓` | 丢弃当前数据包 |
| 重放 / Fuzz | `Ctrl + Enter` | 发送单次重放 / 开始并发 Fuzz |
| 历史流量 | 双击任意行 / 右键 | 一键发送到工作台 / 快捷过滤与复制 cURL |

---

## 给小程序 / 安卓手机抓包

- **PC 微信小程序**：在「设置」导出 `relay-ca.crt` 并导入系统受信任根证书 → 点击顶栏「启动监听」(`127.0.0.1:8083`) → 系统代理或 Proxifier 指向 `127.0.0.1:8083`。
- **安卓手机 / 模拟器**：在「设置」将监听主机改为 `0.0.0.0` 并保存 → 导出 `relay-ca.crt` 装入手机证书 → 点击顶栏「启动监听」→ 手机 Wi-Fi 代理指向 `<电脑局域网IP>:8083`。

---

## 下载使用（Windows）

前往 [GitHub Releases](https://github.com/yichui849778403/Relay/releases/latest) 下载最新的 `Relay-v*-win-x64.zip` 绿色便携包，解压后双击 `Relay.exe` 即可直接运行（Windows 10 / 11 开箱即用，无需安装）。

---

## 从源码构建（Windows）

### 环境要求
- [Node.js](https://nodejs.org/) >= 20 & [pnpm](https://pnpm.io/)
- [Rust (rustup)](https://rustup.rs/)（支持 `x86_64-pc-windows-msvc` 或 `x86_64-pc-windows-gnu`，后者无需安装 Visual Studio）
- Windows 10 / 11（系统已自带 WebView2 Runtime）

### 开发与打包命令
```powershell
# 1. 安装前端依赖
pnpm install

# 2. 开发模式运行（热重载）
.\scripts\run-dev.ps1

# 3. 构建独立 Release 可执行文件（输出至 release\Relay.exe）
.\scripts\build-release.ps1
```

> 打包说明：使用 `windows-msvc`（如 GitHub Actions 云端发布版）会静态内嵌 WebView2Loader，仅需单个 `Relay.exe` 即可绿色运行；若本机使用 `windows-gnu` 工具链构建，将 `release\Relay.exe` 与同目录 `release\WebView2Loader.dll` 放在一起即可运行。

---

## 免责声明

本项目仅用于**已获明确授权的安全测试、网络协议调试、研发联调与教学研究**。请严格遵守当地法律法规与安全测试授权范围，切勿用于任何未授权目标。使用者因违规使用产生的一切后果由使用者自行承担。

## License

[MIT](LICENSE)
